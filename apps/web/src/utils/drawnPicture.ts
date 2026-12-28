/** A picture that is already on the screen, and its natural size. */
export interface DrawnPicture {
    src: string;
    width: number;
    height: number;
}

/**
 * The picture an image element shows now, so that a larger version of it can start from there.
 *
 * @param image - the image element, if there is one
 * @returns nothing when the element has not drawn its picture
 */
export function drawnPicture(image: HTMLImageElement | null): DrawnPicture | undefined {
    if (!image?.complete || !image.naturalWidth || !image.naturalHeight) return undefined;
    return { src: image.currentSrc || image.src, width: image.naturalWidth, height: image.naturalHeight };
}
