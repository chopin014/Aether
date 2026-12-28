import { type MatrixClient, MatrixError, type MatrixEvent } from "matrix-js-sdk/src/matrix";

import { type UrlPreviewApi } from "../modules/UrlPreviewApi";
import { type LinkPreview, previewImageSize } from "./LinkPreview";
import { readHomeserverPreview } from "./homeserverPreview";

/**
 * Somewhere to get a preview from.
 *
 * @returns nothing when the page has no preview.
 * @throws when it could not be found out.
 */
export type LinkPreviewSource = (url: string, signal?: AbortSignal) => Promise<LinkPreview | null>;

/**
 * Previews made by the homeserver, which gets to know the links.
 * @param ts - When the link was sent, as the homeserver may still have the page from then.
 */
export function homeserverPreviews(client: MatrixClient, ts: number): LinkPreviewSource {
    return async (url) => {
        try {
            return readHomeserverPreview(url, await client.getUrlPreview(url, ts));
        } catch (e) {
            // It answers with an error when the page has none or could not be read. Being asked too much is another
            // matter, as is not being reached at all.
            if (e instanceof MatrixError && e.httpStatus !== 429) return null;
            throw e;
        }
    };
}

/**
 * Previews made by modules, for the links that they handle.
 * @param mxEvent - The message that the link is in, once it is sent.
 */
export function modulePreviews(api: UrlPreviewApi, mxEvent?: MatrixEvent): LinkPreviewSource {
    return async (url) => {
        const preview = await api.getPreview(url, mxEvent);
        if (!preview) return null;
        const { title, description, author, siteIcon, image, additionalBundleContent } = preview;
        return {
            title,
            description,
            author,
            icon: siteIcon,
            image: image && {
                src: image.imageThumb,
                mxc: image.mxcImageFull,
                mimetype: image.imageType,
                size: image.fileSize,
                ...previewImageSize(image.width, image.height),
                alt: image.alt,
            },
            video: image?.playable || undefined,
            extra: additionalBundleContent,
        };
    };
}
