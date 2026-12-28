import { decode } from "html-entities";
import { type IPreviewUrlResponse } from "matrix-js-sdk/src/matrix";

import {
    isVideoPage,
    linkDomain,
    type LinkPreview,
    previewDescription,
    previewImageSize,
    previewNumber,
    previewTitle,
} from "./LinkPreview";

/** Pictures smaller than this are taken to be the site's icon. */
const MIN_PICTURE_PX = 96;
const MIN_PICTURE_BYTES = 8192;

/**
 * Reads what a homeserver says about a page.
 *
 * @returns nothing when it says nothing that the link itself does not.
 */
export function readHomeserverPreview(url: string, og: IPreviewUrlResponse): LinkPreview | null {
    let title = previewTitle(og["og:title"]);
    let description = previewDescription(og["og:description"]);
    const siteName = previewTitle(og["og:site_name"]);

    if (title === url) title = undefined;
    if (!title) {
        title = description ?? siteName;
        description = undefined;
    }
    if (description && [siteName, title].some((said) => said?.toLowerCase() === description?.toLowerCase())) {
        description = undefined;
    }

    const preview: LinkPreview = {
        title: title && decode(title),
        description: description && decode(description),
        author: readAuthor(og),
        video: isVideoPage(url, og) || undefined,
    };

    const mxc = og["og:image"];
    if (typeof mxc === "string" && mxc.startsWith("mxc://")) {
        const width = previewNumber(og["og:image:width"]);
        const height = previewNumber(og["og:image:height"]);
        const size = previewNumber(og["matrix:image:size"]);
        const small =
            (width && width < MIN_PICTURE_PX) ||
            (height && height < MIN_PICTURE_PX) ||
            (size && size < MIN_PICTURE_BYTES);
        if (small) {
            preview.icon = mxc;
        } else {
            preview.image = {
                mxc,
                ...previewImageSize(width, height),
                size,
                mimetype: typeof og["og:image:type"] === "string" ? og["og:image:type"] : undefined,
                alt: previewTitle(og["og:image:alt"]),
            };
        }
    }

    if (!preview.title && !preview.image) return null;
    // A site that only says its own name adds nothing to the link.
    if (!preview.image && !preview.description && preview.title?.toLowerCase() === linkDomain(url)) return null;
    return preview;
}

function readAuthor(og: IPreviewUrlResponse): string | undefined {
    const author =
        previewTitle(og["profile:username"]) ?? (og["og:type"] === "article" && previewTitle(og["article:author"]));
    // Many sites put the address of the author's page here.
    return author && !URL.canParse(author) ? author : undefined;
}
