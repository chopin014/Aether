import { describe, expect, it } from "vitest";

import { videoPlayerAddress } from "./videoPlayer";

describe("videoPlayerAddress", () => {
    it.each([
        [
            "https://youtu.be/dQw4w9WgXcQ?t=42",
            "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&playsinline=1&rel=0&start=42",
        ],
        ["https://vimeo.com/1084537", "https://player.vimeo.com/video/1084537?autoplay=1&dnt=1"],
        ["https://vimeo.com/1084537/abc123", "https://player.vimeo.com/video/1084537?h=abc123&autoplay=1&dnt=1"],
        ["https://streamable.com/moo", "https://streamable.com/e/moo?autoplay=1"],
        [
            "https://x.com/SpaceX/status/1845442658397049011?s=20",
            "https://platform.twitter.com/embed/Tweet.html?id=1845442658397049011&maxWidth=1920&theme=dark&dnt=true",
        ],
        [
            "https://mobile.twitter.com/i/status/20/video/1",
            "https://platform.twitter.com/embed/Tweet.html?id=20&maxWidth=1920&theme=dark&dnt=true",
        ],
    ])("plays %s", (url, player) => {
        expect(videoPlayerAddress(url, { video: true })).toBe(player);
    });

    it.each([
        "https://vimeo.com/blog",
        "https://streamable.com/login/reset",
        "https://x.com/SpaceX",
        "https://notx.com/a/status/1",
        "https://www.tiktok.com/@a/video/1",
    ])("has no player for %s", (url) => {
        expect(videoPlayerAddress(url, { video: true })).toBeUndefined();
    });

    it("has none for a post without a video", () => {
        expect(videoPlayerAddress("https://x.com/jack/status/20", {})).toBeUndefined();
    });
});
