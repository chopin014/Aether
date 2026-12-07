/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { EMOTE_HTML_REGEX, emoteHtml, isSafeEmoteUrl } from "./emoteHtml";

describe("emoteHtml", () => {
    it("writes the tag other Matrix apps send", () => {
        expect(emoteHtml("party_parrot", "mxc://example.org:8448/AbC-12_x")).toBe(
            '<img data-mx-emoticon src="mxc://example.org:8448/AbC-12_x" alt=":party_parrot:" ' +
                'title=":party_parrot:" height="32" />',
        );
    });

    it("escapes a shortcode from an older pack", () => {
        expect(emoteHtml(`a"b<c>&`, "mxc://hs/x")).toContain('alt=":a&quot;b&lt;c&gt;&amp;:"');
    });

    it("refuses a URL that could break out of the tag", () => {
        expect(() => emoteHtml("x", 'mxc://hs/x" onerror="alert(1)')).toThrow();
        expect(() => emoteHtml("x", "https://example.com/x.png")).toThrow();
        expect(isSafeEmoteUrl("mxc://[::1]:8448/media")).toBe(true);
        expect(isSafeEmoteUrl("mxc://hs/a/b")).toBe(false);
    });

    it("is matched by the pattern the Markdown step keeps, and nothing looser is", () => {
        expect(EMOTE_HTML_REGEX.test(emoteHtml("gg", "mxc://hs/gg"))).toBe(true);
        expect(EMOTE_HTML_REGEX.test(emoteHtml(`a"b`, "mxc://hs/gg"))).toBe(true);
        expect(EMOTE_HTML_REGEX.test('<img src="mxc://hs/gg" />')).toBe(false);
        expect(
            EMOTE_HTML_REGEX.test(
                '<img data-mx-emoticon src="mxc://hs/gg" alt=":gg:" title=":gg:" height="32" onload="x" />',
            ),
        ).toBe(false);
    });
});
