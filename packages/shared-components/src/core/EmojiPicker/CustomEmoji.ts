/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type Emoji as UnicodeEmoji } from "@matrix-org/emojibase-bindings";

/** An image emoji the host offers in the picker, such as one from a Matrix emoji pack. */
export interface CustomEmoji {
    /**
     * What identifies the emoji: it is passed to `onChoose`, and matched against `selectedEmojis`, `isEmojiDisabled`
     * and the recently used list. For Matrix this is the image's `mxc://` URL, which is also the reaction key.
     */
    key: string;
    /** The name the emoji is typed as, without colons. */
    shortcode: string;
    /** The web address of the image to show. */
    imageUrl: string;
}

/** A group of custom emoji with its own tab in the picker, such as one pack. */
export interface CustomEmojiCategory {
    /** Unique among the categories. */
    id: string;
    /** The name shown above the group and on its tab. */
    name: string;
    /** The web address of the group's icon. The tab shows the first emoji when there is none. */
    iconUrl?: string;
    emojis: CustomEmoji[];
}

/** Any emoji the picker can show. */
export type PickerEmoji = UnicodeEmoji | CustomEmoji;

/** Whether the emoji is one of the host's custom emoji. */
export function isCustomEmoji(emoji: PickerEmoji): emoji is CustomEmoji {
    return "imageUrl" in emoji;
}

/** What identifies the emoji: the Unicode text, or a custom emoji's key. */
export function emojiKey(emoji: PickerEmoji): string {
    return isCustomEmoji(emoji) ? emoji.key : emoji.unicode;
}
