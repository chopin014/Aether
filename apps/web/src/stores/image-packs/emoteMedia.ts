/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { mediaFromMxc } from "../../customisations/Media";

/**
 * The web address of a custom emoji's image, or null without a client or for an unusable URL.
 *
 * Emoji load their original image rather than a thumbnail: homeservers keep only a few fixed thumbnail sizes, often
 * cropped or larger than the emoji, and thumbnails of animated emoji usually stand still. Pack images are small.
 * The address is the media endpoint the rest of the app uses, which the service worker signs where the homeserver
 * wants authenticated media.
 * @param url - The image's `mxc://` URL.
 */
export function emoteImageUrl(url: string): string | null {
    const client = MatrixClientPeg.get();
    if (!client || !url.startsWith("mxc://")) return null;
    return mediaFromMxc(url, client).srcHttp;
}
