import path from "node:path";

import type { DirectShareStore } from "./direct-share-store.js";

/** The scheme that the page plays directly shared videos from, as `aether-media://direct-share/<bundle id>`. */
export const MEDIA_SCHEME = "aether-media";
export const MEDIA_HOST = "direct-share";

/**
 * What may be played, by extension. Other people choose what these files hold, so they are only ever served as video:
 * never as something that could run in the app, such as a page or an SVG.
 */
const VIDEO_TYPES: Record<string, string> = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    // Chromium refuses the QuickTime type, but plays most of these files as the MP4 they nearly are.
    ".mov": "video/mp4",
    ".webm": "video/webm",
    ".mkv": "video/webm",
    ".ogv": "video/ogg",
};

/** How much is read at a time: enough to keep up with any video, little enough to stop soon after a jump. */
const CHUNK_LENGTH = 512 * 1024;
/** How long a finished download may take to get its final name. */
const RENAME_MS = 100;

/**
 * Reads the part of a video from `start` to `end`, both included, only as fast as it is wanted. Where it is not here
 * yet, the reading goes on once it is.
 */
function streamOf(store: DirectShareStore, id: string, start: number, end: number): ReadableStream<Uint8Array> {
    let at = start;
    const gone = new AbortController();
    return new ReadableStream<Uint8Array>({
        async pull(controller): Promise<void> {
            try {
                const here = await store.waitForBytes(id, at, gone.signal);
                const length = Math.min(CHUNK_LENGTH, here, end - at + 1);
                const bytes = await store.read(id, at, length).catch(async () => {
                    // A download gets its final name as soon as it is all here, which can be right now.
                    await new Promise((resolve) => setTimeout(resolve, RENAME_MS));
                    return store.read(id, at, length);
                });
                // The player went away during the read.
                if (gone.signal.aborted) return;
                at += bytes.length;
                controller.enqueue(bytes);
                if (at > end) controller.close();
            } catch (error) {
                if (!gone.signal.aborted) controller.error(error);
            }
        },
        cancel: () => gone.abort(),
    });
}

/** The part of a file that a Range header asks for, null for all of it, or "bad" if there is no such part. */
function rangeOf(header: string | null, size: number): { start: number; end: number } | null | "bad" {
    const match = header?.match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2])) return null;
    const [, first, last] = match;
    // Without a start, it is the last so many bytes.
    const start = first ? Number(first) : Math.max(0, size - Number(last));
    const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
    return start < size && start <= end ? { start, end } : "bad";
}

/**
 * Answers the page's requests for videos that are shared from this computer, or downloaded to it, also while they still
 * are: every piece was checked before it was written. Bundle IDs are random and stay on this computer, so nothing else
 * loaded in the app can ask for one.
 */
export async function serveMedia(store: DirectShareStore, request: Request): Promise<Response> {
    const url = new URL(request.url);
    const missing = new Response(null, { status: 404 });
    if (request.method !== "GET" || url.host !== MEDIA_HOST) return missing;

    const id = url.pathname.slice(1);
    const file = await store.playable(id).catch(() => null);
    const type = file && VIDEO_TYPES[path.extname(file.name).toLowerCase()];
    if (!file || !type) return missing;

    const { size } = file;
    const range = rangeOf(request.headers.get("range"), size);
    const headers: Record<string, string> = {
        "Content-Type": type,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; media-src 'self'; sandbox",
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
    };
    if (range === "bad" || size === 0) {
        return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    headers["Content-Length"] = String(end - start + 1);
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    return new Response(streamOf(store, id, start, end), { status: range ? 206 : 200, headers });
}
