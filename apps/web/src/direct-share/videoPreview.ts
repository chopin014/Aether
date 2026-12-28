import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { type DirectSharePreview, MAX_PREVIEW_LENGTH } from "./content";
import { bareFrame } from "./tinyFrame";

const logger = rootLogger.getChild("DirectShare");

/** The longest side of the frame, in pixels: a hint of colours and shapes once blurred, in well under a kilobyte. */
const FRAME_SIDE = 40;
/** Tried in turn until the frame is small enough. */
const QUALITIES = [0.7, 0.4, 0.1];
/** How long a video may take to give up a frame. The share goes out without one after that. */
const TIMEOUT_MS = 5_000;
/** Videos often start in black, so the frame is taken a little way in, but never far: that would take long to reach. */
const FRAME_AT = { share: 0.1, atMost: 10 };

function once(video: HTMLVideoElement, event: "loadedmetadata" | "seeked", signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const fail = (): void => reject(new Error(video.error?.message ?? "The video took too long"));
        video.addEventListener(event, () => resolve(), { once: true, signal });
        video.addEventListener("error", fail, { once: true, signal });
        signal.addEventListener("abort", fail, { once: true });
    });
}

/** Draws the frame a video is at, small, as base64 WebP. */
function drawFrame(video: HTMLVideoElement): string | undefined {
    const scale = FRAME_SIDE / Math.max(video.videoWidth, video.videoHeight);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.imageSmoothingQuality = "high";
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    for (const quality of QUALITIES) {
        const [type, picture] = canvas.toDataURL("image/webp", quality).split(";base64,");
        // Browsers that cannot write WebP give a PNG instead.
        const image = type === "data:image/webp" && picture ? bareFrame(picture) : undefined;
        if (!image) return undefined;
        if (image.length <= MAX_PREVIEW_LENGTH) return image;
    }
    return undefined;
}

/**
 * Makes the hint of a video that goes in its message; see {@link DirectSharePreview}.
 * @returns The preview, or undefined for files that are not videos, or that this app cannot show.
 */
export async function makeVideoPreview(file: File): Promise<DirectSharePreview | undefined> {
    if (!file.type.startsWith("video/")) return undefined;
    // Chromium refuses the QuickTime type, but plays most of these files as the MP4 they nearly are.
    const source = file.type === "video/quicktime" ? new Blob([file], { type: "video/mp4" }) : file;
    const url = URL.createObjectURL(source);
    const video = document.createElement("video");
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), TIMEOUT_MS);
    try {
        video.muted = true;
        video.preload = "auto";
        const loaded = once(video, "loadedmetadata", waiting.signal);
        video.src = url;
        await loaded;
        const { videoWidth: width, videoHeight: height, duration } = video;
        // A file with only sound in it has no size.
        if (!width || !height) return undefined;
        const known = Number.isFinite(duration);
        const seeked = once(video, "seeked", waiting.signal);
        video.currentTime = known ? Math.min(duration * FRAME_AT.share, FRAME_AT.atMost) : 0;
        await seeked;
        const image = drawFrame(video);
        if (!image) return undefined;
        return { image, width, height, ...(known ? { duration: Math.round(duration * 10) / 10 } : {}) };
    } catch (error) {
        logger.warn("Could not make a preview of a video", error);
        return undefined;
    } finally {
        clearTimeout(timer);
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(url);
    }
}
