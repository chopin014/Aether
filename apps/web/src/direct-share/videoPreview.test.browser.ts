import { afterEach, describe, expect, it, vi } from "vitest";

import { MAX_PREVIEW_LENGTH } from "./content";
import { isTinyFrame } from "./tinyFrame";
import { makeVideoPreview } from "./videoPreview";

/** Records a short clip of a canvas: black at first, then half red and half blue. */
async function recordClip(): Promise<File> {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext("2d")!;
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
    const parts: Blob[] = [];
    recorder.ondataavailable = ({ data }) => parts.push(data);
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    const end = performance.now() + 600;
    while (performance.now() < end) {
        context.fillStyle = "#f00";
        context.fillRect(0, 0, 160, 180);
        context.fillStyle = "#00f";
        context.fillRect(160, 0, 160, 180);
        await new Promise(requestAnimationFrame);
    }
    recorder.stop();
    await stopped;
    return new File(parts, "clip.webm", { type: "video/webm" });
}

describe("makeVideoPreview", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("makes a tiny frame of a video, with its real size", async () => {
        const preview = (await makeVideoPreview(await recordClip()))!;

        expect(preview).toMatchObject({ width: 320, height: 180 });
        expect(preview.image.length).toBeLessThan(MAX_PREVIEW_LENGTH);
        // What others check before they show it.
        expect(isTinyFrame(preview.image)).toBe(true);
        const image = new Image();
        image.src = `data:image/webp;base64,${preview.image}`;
        await image.decode();
        expect([image.naturalWidth, image.naturalHeight]).toEqual([40, 23]);

        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        const [red, , blue] = context.getImageData(5, 10, 1, 1).data;
        expect(red).toBeGreaterThan(blue + 100);
        const right = context.getImageData(35, 10, 1, 1).data;
        expect(right[2]).toBeGreaterThan(right[0] + 100);
    });

    it("has none for other files, or for videos it cannot read, and leaves nothing behind", async () => {
        const made = vi.spyOn(URL, "createObjectURL");
        const revoked = vi.spyOn(URL, "revokeObjectURL");
        expect(await makeVideoPreview(new File(["zip"], "a.zip", { type: "application/zip" }))).toBeUndefined();
        expect(made).not.toHaveBeenCalled();
        expect(await makeVideoPreview(new File(["not a video"], "a.mp4", { type: "video/mp4" }))).toBeUndefined();
        expect(revoked).toHaveBeenCalledTimes(1);
    });
});
