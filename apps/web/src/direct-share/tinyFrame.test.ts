import { describe, expect, it } from "vitest";

import { bareFrame, isTinyFrame } from "./tinyFrame";

/** Pictures of one colour; the starts of them, for the big ones. */
const LOSSY = "UklGRjIAAABXRUJQVlA4ICYAAABwAQCdASoQAAkAB0CWJaACdAFAAAD+4LljCaSdH6P+7/1JPwAAAA==";
const LOSSLESS = "UklGRh4AAABXRUJQVlA4TBEAAAAvDwACAAdQlCIXpf+BiOh/AAA=";
const LOSSY_2000 = "UklGRpYhAABXRUJQVlA4IIohAAAQ8QOdASrQB9AHP/3+/3+/uzayIAgD8D+JaW7h";
const LOSSLESS_8192 = "UklGRj4KAABXRUJQVlA4TDIKAAAv/9//BwdQlCIXpf9BExIk+H+7PSISfUFAkvT/";
const ANIMATED = "UklGRsAAAABXRUJQVlA4WAoAAAACAAAADwAACAAAQU5JTQYAAAAAAAAAAABBTk1GRgAA";
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI";

describe("isTinyFrame", () => {
    it("takes a small still frame", () => {
        expect(isTinyFrame(LOSSY)).toBe(true);
        expect(isTinyFrame(LOSSLESS)).toBe(true);
    });

    it.each([
        ["a big lossy picture", LOSSY_2000],
        ["a picture of 8192 pixels a side in 3.5 KB", LOSSLESS_8192],
        ["an animation", ANIMATED],
        ["a JPEG", JPEG],
        ["a cut off file", "UklGRg=="],
        ["what is not base64", "UklGR"],
    ])("refuses %s", (_, image) => {
        expect(isTinyFrame(image)).toBe(false);
    });
});

describe("bareFrame", () => {
    /** Puts a colour profile around a plain picture, as Chromium does. */
    function wrap(base64: string): string {
        const text = atob(base64);
        const part = (name: string, data: string): string =>
            `${name}${String.fromCharCode(data.length, 0, 0, 0)}${data}${data.length % 2 ? "\0" : ""}`;
        const extended = `${part("VP8X", "\x20\0\0\0\x0f\0\0\x08\0\0")}${part("ICCP", "odd")}${text.slice(12)}`;
        return btoa(`RIFF${String.fromCharCode(extended.length + 4, 0, 0, 0)}WEBP${extended}`);
    }

    it("leaves only the frame", () => {
        expect(isTinyFrame(wrap(LOSSY))).toBe(false);
        expect(bareFrame(wrap(LOSSY))).toBe(LOSSY);
        expect(bareFrame(LOSSLESS)).toBe(LOSSLESS);
    });

    it("finds none in what has none", () => {
        expect(bareFrame("")).toBeUndefined();
        expect(bareFrame(ANIMATED)).toBeUndefined();
        expect(bareFrame(wrap(LOSSY).slice(0, 80))).toBeUndefined();
    });
});
