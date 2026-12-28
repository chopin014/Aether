import { describe, expect, it, vi } from "vitest";

import { MAX_LINK_PREVIEW_ICON_LENGTH } from "./linkPreviewBundle";
import { encodeIcon, encodePicture } from "./linkPictureEncoder";

// It works in a worker, which is not built here.
vi.mock("../BlurhashEncoder", () => ({
    BlurhashEncoder: {
        instance: { getBlurhash: ({ width, height }: ImageData) => Promise.resolve(`${width}x${height}`) },
    },
}));

/** A picture with four colours, or one. */
async function picture(width: number, height: number, plain = false, type = "image/png"): Promise<Uint8Array> {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width, height });
    const context = canvas.getContext("2d")!;
    ["#c33", "#3c3", "#33c", "#cc3"].forEach((colour, i) => {
        context.fillStyle = plain ? "#8cd8ec" : colour;
        context.fillRect((i % 2) * (width / 2), i > 1 ? height / 2 : 0, width / 2, height / 2);
    });
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type));
    return new Uint8Array(await blob!.arrayBuffer());
}
const svg = (inside: string): Uint8Array =>
    new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">${inside}</svg>`);

async function pixels(url: string): Promise<{ width: number; at: (x: number, y: number) => number[] }> {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width: image.naturalWidth, height: image.naturalHeight });
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    return { width: image.naturalWidth, at: (x, y) => [...context.getImageData(x, y, 1, 1).data] };
}

describe("encodePicture", () => {
    it("makes a large picture smaller", async () => {
        const made = await encodePicture(await picture(2400, 1200), "image/png");
        expect(made).toMatchObject({ width: 960, height: 480 });
        expect(made.blob.type).toBe("image/webp");
        expect(made.blurhash).toBe("64x32");
    });

    it("leaves a small one as large as it is, and can cut its bars off", async () => {
        const body = await picture(480, 360);
        await expect(encodePicture(body, "image/png")).resolves.toMatchObject({ width: 480, height: 360 });
        await expect(encodePicture(body, "image/png", 16 / 9)).resolves.toMatchObject({ width: 480, height: 270 });
        await expect(encodePicture(body, "image/png", 9 / 16)).resolves.toMatchObject({ width: 203, height: 360 });
    });

    it("refuses what is no picture, and one that shows nothing", async () => {
        await expect(encodePicture(new Uint8Array([1, 2, 3]), "image/png")).rejects.toThrow(
            "The source image cannot be decoded",
        );
        await expect(encodePicture(await picture(300, 300, true), "image/png")).rejects.toThrow("Shows nothing");
    });
});

describe("encodeIcon", () => {
    it("makes one that fits into a message", async () => {
        const icon = await encodeIcon(await picture(512, 512), "image/png");
        expect(icon).toMatch(/^data:image\/webp;base64,/);
        expect(icon!.length).toBeLessThanOrEqual(MAX_LINK_PREVIEW_ICON_LENGTH);
        expect((await pixels(icon!)).width).toBe(44);
    });

    it("puts something behind one that could not be seen in every theme", async () => {
        const dark = await encodeIcon(svg(`<circle cx="16" cy="16" r="10" fill="#000"/>`), "image/svg+xml");
        expect((await pixels(dark!)).at(22, 2)[0]).toBeGreaterThan(240);
        const light = await encodeIcon(svg(`<circle cx="16" cy="16" r="10" fill="#fff"/>`), "image/svg+xml");
        const [r, , , alpha] = (await pixels(light!)).at(22, 2);
        expect(alpha).toBeGreaterThan(240);
        expect(r).toBeLessThan(60);
        const coloured = await encodeIcon(svg(`<circle cx="16" cy="16" r="10" fill="#c33"/>`), "image/svg+xml");
        expect((await pixels(coloured!)).at(22, 1)[3]).toBeLessThan(20);
    });

    it("has none for a dot", async () => {
        await expect(encodeIcon(await picture(2, 2), "image/png")).resolves.toBeUndefined();
    });
});
