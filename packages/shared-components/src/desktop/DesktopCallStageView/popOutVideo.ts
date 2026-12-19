/** Whether the app can show a video in a window of its own that stays on top, as Discord's "Pop Out Stream" does. */
export function canPopOutVideo(doc: Document | undefined = globalThis.document): boolean {
    return !!doc?.pictureInPictureEnabled;
}

/**
 * Shows the video inside an element in a window of its own that stays on top of other apps, or brings it back if it
 * is already there. The video keeps playing from the same track, so nothing is received twice.
 *
 * @param container - The element holding the stream's video.
 */
export async function popOutVideo(container: Element | null): Promise<void> {
    const video = container?.querySelector("video");
    if (!video) return;
    const doc = video.ownerDocument;
    try {
        if (doc.pictureInPictureElement === video) await doc.exitPictureInPicture();
        else await video.requestPictureInPicture();
    } catch {
        // The window can be refused, such as without a user gesture; the stream stays where it is.
    }
}
