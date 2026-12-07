/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { type CustomEmojiCategory } from "@element-hq/web-shared-components";

import { type ImagePack } from "../stores/image-packs/imagePackEvents";
import { emoteImageUrl } from "../stores/image-packs/emoteMedia";
import { packName } from "../stores/image-packs/packName";

/**
 * The emoji of each pack as picker categories, in the packs' order, leaving out stickers and packs with no emoji.
 * Each emoji's key is its `mxc://` URL, which is also what a reaction with it uses.
 * @param packs - The packs usable where the picker is open.
 * @param client - The client, to name the packs and load their images.
 */
export function customEmojiCategories(packs: ImagePack[], client: MatrixClient): CustomEmojiCategory[] {
    const categories: CustomEmojiCategory[] = [];
    for (const pack of packs) {
        const emojis = pack.images.flatMap((image) => {
            const imageUrl = image.usage.has("emoticon") ? emoteImageUrl(image.url) : null;
            return imageUrl ? [{ key: image.url, shortcode: image.shortcode, imageUrl }] : [];
        });
        if (!emojis.length) continue;
        categories.push({
            id: pack.id,
            name: packName(pack, client),
            iconUrl: (pack.avatarUrl && emoteImageUrl(pack.avatarUrl)) || undefined,
            emojis,
        });
    }
    return categories;
}
