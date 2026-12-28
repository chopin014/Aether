/** The longest side a preview's frame may have, in pixels. They are made 40 pixels across. */
const MAX_SIDE = 64;

const fourCharacters = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));

/**
 * Whether an image is one small still frame of WebP. Few bytes can still unpack into a picture that takes hundreds of
 * megabytes to draw, so this has to be known before the browser is given one from a message.
 *
 * Only the two plain forms of WebP pass, a lossy or a lossless frame on its own: the third can be animated, and says
 * its size in more than one place.
 *
 * @param base64 - The image.
 */
export function isTinyFrame(base64: string): boolean {
    let bytes: Uint8Array;
    try {
        // Its first 30 bytes, which say all this.
        bytes = Uint8Array.from(atob(base64.slice(0, 40)), (char) => char.charCodeAt(0));
    } catch {
        return false;
    }
    if (bytes.length < 30 || fourCharacters(bytes, 0) !== "RIFF" || fourCharacters(bytes, 8) !== "WEBP") return false;
    const view = new DataView(bytes.buffer);
    let width: number;
    let height: number;
    switch (fourCharacters(bytes, 12)) {
        case "VP8 ":
            // Sizes follow the mark that starts a frame, with how to scale it in the top two bits.
            if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return false;
            width = view.getUint16(26, true) & 0x3fff;
            height = view.getUint16(28, true) & 0x3fff;
            break;
        case "VP8L": {
            if (bytes[20] !== 0x2f) return false;
            const sizes = view.getUint32(21, true);
            width = (sizes & 0x3fff) + 1;
            height = ((sizes >>> 14) & 0x3fff) + 1;
            break;
        }
        default:
            return false;
    }
    return width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE;
}

/**
 * Takes the one frame of a WebP picture out of what surrounds it, such as the colour profile browsers add, which weighs
 * more than so small a frame itself. The result is in one of the forms {@link isTinyFrame} takes.
 *
 * @param base64 - The picture.
 * @returns The frame as a picture of its own, or undefined if there is none.
 */
export function bareFrame(base64: string): string | undefined {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    if (bytes.length < 12) return undefined;
    const view = new DataView(bytes.buffer);
    // After the header, parts one after the other: a name, how long it is, and that much of it, made even.
    for (let at = 12; at + 8 <= bytes.length;) {
        const length = view.getUint32(at + 4, true);
        const end = at + 8 + length + (length % 2);
        if (["VP8 ", "VP8L"].includes(fourCharacters(bytes, at)) && end <= bytes.length) {
            const frame = new Uint8Array(12 + end - at);
            frame.set(bytes.subarray(0, 12));
            frame.set(bytes.subarray(at, end), 12);
            new DataView(frame.buffer).setUint32(4, frame.length - 8, true);
            return btoa(String.fromCharCode(...frame));
        }
        at = end;
    }
    return undefined;
}
