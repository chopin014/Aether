/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * How a custom emoji is written into a message, and how it is found again.
 *
 * The spec sends a custom emoji as an `<img data-mx-emoticon>` in the message's HTML and as `:shortcode:` in its plain
 * text. This is the exact form Cinny, FluffyChat and Nheko send, so their messages and Aether's look the same.
 */

import escapeHtml from "escape-html";

/** The height the spec asks for, which apps without their own emoji style draw at. */
const EMOTE_HEIGHT = 32;

/** An `mxc://` URL with nothing in it that could break out of an HTML attribute. */
const SAFE_MXC = /^mxc:\/\/[A-Za-z0-9.:[\]-]+\/[A-Za-z0-9_-]+$/;

/** Whether a URL can be written into an emoji tag. */
export function isSafeEmoteUrl(url: string): boolean {
    return SAFE_MXC.test(url);
}

/** The text a custom emoji stands for in plain text: its shortcode between colons. */
export function emoteText(shortcode: string): string {
    return `:${shortcode}:`;
}

/**
 * The HTML of a custom emoji in a message.
 * @param shortcode - The emoji's shortcode, without colons.
 * @param url - Where the image is: an `mxc://` URL.
 */
export function emoteHtml(shortcode: string, url: string): string {
    if (!isSafeEmoteUrl(url)) throw new Error("A custom emoji needs a plain mxc:// URL");
    const text = escapeHtml(emoteText(shortcode));
    return `<img data-mx-emoticon src="${url}" alt="${text}" title="${text}" height="${EMOTE_HEIGHT}" />`;
}

/**
 * Matches exactly what {@link emoteHtml} writes, so the Markdown step can keep it as HTML. Anything else that looks
 * like an image tag stays text, as before.
 */
export const EMOTE_HTML_REGEX =
    /^<img data-mx-emoticon src="mxc:\/\/[A-Za-z0-9.:[\]-]+\/[A-Za-z0-9_-]+" alt=":[^"<>]+:" title=":[^"<>]+:" height="32" \/>$/;
