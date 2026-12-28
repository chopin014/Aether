import { BlurhashEncoder } from "../BlurhashEncoder";
import { MAX_LINK_PREVIEW_ICON_LENGTH } from "./linkPreviewBundle";

/** Twice as wide as it is ever shown. */
const MAX_WIDTH = 960;
const MAX_HEIGHT = 1200;
/** Anything larger would take more memory than a picture this size is worth. */
const MAX_PIXELS = 60_000_000;
/** The site's icon is shown at 22 pixels at most. */
const ICON_PX = 44;
const BLURHASH_PX = 64;

/** A picture made ready to be sent with a preview. */
export interface EncodedPicture {
    blob: Blob;
    width: number;
    height: number;
    blurhash: string;
}

interface Area {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** The middle of a picture in some shape, or all of it. */
export function middle(width: number, height: number, shape = width / height): Area {
    const w = Math.min(width, height * shape);
    const h = Math.min(height, width / shape);
    return { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
}

/** Decodes a picture. Vector ones are drawn as pictures too, so that nothing in them runs. */
async function decode(body: Uint8Array, contentType: string): Promise<HTMLImageElement> {
    const url = URL.createObjectURL(new Blob([body as BlobPart], { type: contentType.split(";")[0].trim() }));
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        if (image.naturalWidth * image.naturalHeight > MAX_PIXELS) throw new Error("Too many pixels");
        return image;
    } finally {
        URL.revokeObjectURL(url);
    }
}

function draw(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.imageSmoothingQuality = "high";
    return [canvas, context];
}

/**
 * Makes a picture as small as it can be shown well. Drawing it anew also leaves behind everything in the file that is
 * not the picture, such as where it was taken.
 *
 * @param shape - Its width divided by its height, to cut its sides off.
 * @throws when it is not a picture that can be shown.
 */
export async function encodePicture(body: Uint8Array, contentType: string, shape?: number): Promise<EncodedPicture> {
    const image = await decode(body, contentType);
    const { naturalWidth, naturalHeight } = image;
    if (!naturalWidth || !naturalHeight) throw new Error("Has no size");
    const area = middle(naturalWidth, naturalHeight, shape);
    const scale = Math.min(1, MAX_WIDTH / area.width, MAX_HEIGHT / area.height);
    const width = Math.max(1, Math.round(area.width * scale));
    const height = Math.max(1, Math.round(area.height * scale));

    const [canvas, context] = draw(width, height);
    context.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, width, height);
    const small = Math.min(1, BLURHASH_PX / Math.max(width, height));
    const [smallWidth, smallHeight] = [width, height].map((side) => Math.max(1, Math.round(side * small)));
    const [, smallContext] = draw(smallWidth, smallHeight);
    smallContext.drawImage(canvas, 0, 0, smallWidth, smallHeight);

    const pixels = smallContext.getImageData(0, 0, smallWidth, smallHeight);
    if (isPlain(pixels)) throw new Error("Shows nothing");

    const [blob, blurhash] = await Promise.all([
        new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((made) => (made ? resolve(made) : reject(new Error("Could not encode"))), "image/webp", 0.82);
        }),
        BlurhashEncoder.instance.getBlurhash(pixels),
    ]);
    return { blob, width, height, blurhash };
}

/** Whether a picture is a single colour, which some sites give when they have none. */
export function isPlain({ data }: Pick<ImageData, "data">): boolean {
    return data.every((value, i) => Math.abs(value - data[i % 4]) < 6);
}

/** What a site's icon needs behind it to be seen in every theme. */
export function iconBackground({ data }: Pick<ImageData, "data">): string | undefined {
    let solid = 0;
    let light = 0;
    for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3] / 255;
        solid += alpha;
        light += alpha * (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    }
    const all = data.length / 4;
    // One that fills its square has its own background.
    if (!solid || solid / all > 0.85) return undefined;
    const lightness = light / solid;
    if (lightness < 70) return "#ffffff";
    return lightness > 215 ? "#26272b" : undefined;
}

/**
 * Makes a site's icon small enough to be part of a message.
 *
 * @returns nothing when it does not fit.
 * @throws when it is not a picture.
 */
export async function encodeIcon(body: Uint8Array, contentType: string): Promise<string | undefined> {
    const image = await decode(body, contentType);
    // Vector pictures may not have a size of their own.
    const width = image.naturalWidth || ICON_PX;
    const height = image.naturalHeight || ICON_PX;
    if (width < 8 || height < 8) return undefined;
    const paint = (space: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
        const [canvas, context] = draw(ICON_PX, ICON_PX);
        const scale = (ICON_PX - 2 * space) / Math.max(width, height);
        const [w, h] = [width * scale, height * scale];
        context.drawImage(image, (ICON_PX - w) / 2, (ICON_PX - h) / 2, w, h);
        return [canvas, context];
    };
    let [canvas, context] = paint(0);
    const background = iconBackground(context.getImageData(0, 0, ICON_PX, ICON_PX));
    if (background) {
        [canvas, context] = paint(7);
        context.globalCompositeOperation = "destination-over";
        context.fillStyle = background;
        context.beginPath();
        context.roundRect(0, 0, ICON_PX, ICON_PX, 10);
        context.fill();
    }
    for (const quality of [0.9, 0.6]) {
        const url = canvas.toDataURL("image/webp", quality);
        if (url.length <= MAX_LINK_PREVIEW_ICON_LENGTH) return url;
    }
    return undefined;
}
