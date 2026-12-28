import { describe, expect, it } from "vitest";

import { watchableLink } from "./watchableLinks";

describe("watchableLink", () => {
    it.each([
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://youtu.be/dQw4w9WgXcQ",
        "https://www.youtube.com/shorts/tPEE9ZwTmy0",
    ])("offers YouTube videos everywhere: %s", (url) => {
        expect(watchableLink(url, false)).toBe(url);
        expect(watchableLink(url, true)).toBe(url);
    });

    it.each([
        "https://www.twitch.tv/gaules",
        "https://www.twitch.tv/videos/2000000000",
        "https://www.twitch.tv/tteuw/clip/ShinyEsteemedDove-AqAr",
        "https://clips.twitch.tv/ShinyEsteemedDove-AqAr",
        "https://kick.com/xqc",
        "https://kick.com/xqc/videos/0b4d6e4e-6a2c",
        "https://www.dailymotion.com/video/x8jjtem",
        "https://dai.ly/x8jjtem",
        "https://streamable.com/dnd1",
        "https://www.tiktok.com/@scout2015/video/6718335390845095173",
        "https://vm.tiktok.com/ZMabc123/",
    ])("offers videos on other sites only where whole sites can be opened: %s", (url) => {
        expect(watchableLink(url, false)).toBeUndefined();
        expect(watchableLink(url, true)).toBe(url);
    });

    it.each([
        ["https://vimeo.com/76979871", "https://player.vimeo.com/video/76979871"],
        ["https://vimeo.com/76979871/abcdef0123", "https://player.vimeo.com/video/76979871?h=abcdef0123"],
        ["https://vimeo.com/channels/staffpicks/76979871", "https://player.vimeo.com/video/76979871"],
        ["https://player.vimeo.com/video/76979871?h=ab12", "https://player.vimeo.com/video/76979871?h=ab12"],
    ])("opens %s as Vimeo's player", (url, player) => {
        expect(watchableLink(url, true)).toBe(player);
    });

    it.each([
        "https://www.google.com/",
        "https://openai.com/",
        "https://github.com/torvalds/linux",
        "https://www.youtube.com/@MrBeast",
        "https://www.twitch.tv/directory",
        "https://www.twitch.tv/",
        "https://kick.com/browse",
        "https://www.tiktok.com/@khaby.lame",
        "https://vimeo.com/features",
        // Protected video does not play in the app.
        "https://www.netflix.com/title/80057281",
        "https://www.disneyplus.com/",
        "https://twitch.tv.example.org/gaules",
        "http://kick.com/xqc",
    ])("does not offer %s", (url) => {
        expect(watchableLink(url, true)).toBeUndefined();
    });
});
