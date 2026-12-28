import fs from "node:fs/promises";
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

/** Reads the part of a file from `start` to `end`, both included, only as fast as it is wanted. */
function streamOf(handle: fs.FileHandle, start: number, end: number): ReadableStream<Uint8Array> {
    let at = start;
    const close = (): Promise<void> => handle.close().catch(() => {});
    return new ReadableStream<Uint8Array>({
        async pull(controller): Promise<void> {
            try {
                const buffer = new Uint8Array(Math.min(CHUNK_LENGTH, end - at + 1));
                const { bytesRead } = await handle.read(buffer, 0, buffer.length, at);
                at += bytesRead;
                if (bytesRead > 0) controller.enqueue(buffer.subarray(0, bytesRead));
                if (bytesRead > 0 && at <= end) return;
                await close();
                controller.close();
            } catch (error) {
                // Also reached when the player went away during the read, where this does nothing more.
                await close();
                controller.error(error);
            }
        },
        cancel: close,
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
 * Answers the page's requests for videos that are shared from this computer, or were downloaded to it. Bundle IDs are
 * random and stay on this computer, so nothing else loaded in the app can ask for one.
 */
export async function serveMedia(store: DirectShareStore, request: Request): Promise<Response> {
    const url = new URL(request.url);
    const missing = new Response(null, { status: 404 });
    if (request.method !== "GET" || url.host !== MEDIA_HOST) return missing;

    const file = await store.playablePathOf(url.pathname.slice(1)).catch(() => null);
    const type = file && VIDEO_TYPES[path.extname(file).toLowerCase()];
    if (!file || !type) return missing;

    const handle = await fs.open(file, "r").catch(() => null);
    if (!handle) return missing;
    try {
        const { size } = await handle.stat();
        const range = rangeOf(request.headers.get("range"), size);
        const headers: Record<string, string> = {
            "Content-Type": type,
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; media-src 'self'; sandbox",
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store",
        };
        if (range === "bad" || size === 0) {
            await handle.close();
            return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
        }
        const { start, end } = range ?? { start: 0, end: size - 1 };
        headers["Content-Length"] = String(end - start + 1);
        if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
        return new Response(streamOf(handle, start, end), { status: range ? 206 : 200, headers });
    } catch {
        await handle.close().catch(() => {});
        return missing;
    }
}
