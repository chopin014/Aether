import { describe, expect, it } from "vitest";

import { hasDrawnPlay, isPost, isVideoPage, linkDomain, previewImageSize, previewTitle } from "./LinkPreview";

describe("isVideoPage", () => {
    it.each([
        ["https://youtu.be/dQw4w9WgXcQ", { "og:video:url": "x" }, true],
        ["https://www.youtube.com/@someone", {}, false],
        ["https://example.org/clip", { "og:type": "video.other" }, true],
        ["https://example.org/film", { "og:type": "video.movie" }, false],
        ["https://news.example.org/", { "og:video": "x" }, false],
        ["https://x.com/a/status/1", { "og:image": "https://jf.x.com/images/media-preview/1?filesize=small" }, true],
        ["https://x.com/a/status/1", { "og:image": "https://pbs.twimg.com/media/A7?format=webp" }, false],
        ["https://x.com/a/status/1", { "og:type": "video.other" }, true],
        ["https://x.com/a/status/1", { "og:type": "article" }, false],
        // Something that cannot be made into text, from a sender who means harm.
        ["https://x.com/a/status/1", { "og:image": { toString: null } }, false],
        ["https://tenor.com/view/cat", { "og:type": "video.other" }, false],
        ["https://www.tiktok.com/@ann/video/123", {}, true],
        ["https://vm.tiktok.com/abc", {}, true],
        ["https://www.tiktok.com/@ann", {}, false],
        ["https://www.facebook.com/nasa", { "og:type": "video.other" }, false],
        ["https://www.facebook.com/watch/?v=1", {}, true],
    ])("%s with %o: %s", (url, og, video) => {
        expect(isVideoPage(url, og)).toBe(video);
    });
});

describe("isPost", () => {
    it.each([
        ["https://www.instagram.com/p/BsOGulcndj-/", true],
        ["https://www.instagram.com/natgeo/", false],
        ["https://x.com/jack/status/20", true],
        ["https://x.com/NASA", false],
        ["https://old.reddit.com/r/pics/comments/haucpf/title", true],
        ["https://www.facebook.com/nasa", false],
        ["https://example.org/cat.PNG", true],
        ["https://example.org/", false],
    ])("%s: %s", (url, post) => {
        expect(isPost(url)).toBe(post);
    });
});

it("knows the pictures that come with a play button", () => {
    expect(hasDrawnPlay("https://www.tiktok.com/@ann/video/1")).toBe(true);
    expect(hasDrawnPlay("https://youtu.be/1")).toBe(false);
});

it("names the site a link leads to, whatever is in front of it", () => {
    expect(linkDomain("https://www.example.org/a")).toBe("example.org");
    expect(linkDomain("https://bank.com@evil.org/")).toBe("evil.org");
});

it("makes one short line out of a title", () => {
    expect(previewTitle("  a\n\t b  ")).toBe("a b");
    expect(previewTitle(" ")).toBeUndefined();
    expect(previewTitle({})).toBeUndefined();
    expect(previewTitle("a".repeat(5000))).toHaveLength(300);
});

it("gives a picture its place", () => {
    expect(previewImageSize("1200", 630)).toEqual({ width: 1200, height: 630 });
    expect(previewImageSize(1200, 10)).toEqual({ width: 1200, height: 300 });
    expect(previewImageSize(-1, Number.NaN)).toEqual({ width: 48, height: 48 });
});
