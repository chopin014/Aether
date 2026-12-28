// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LinkPreviewFetchResult } from "shared-types";
import { mockPlatformPeg, unmockPlatformPeg } from "test-utils";

import BasePlatform from "../BasePlatform";
import { devicePreviews, makeLinkPreview } from "./devicePreview";
import { encodeIcon, encodePicture } from "./linkPictureEncoder";
import { type LinkPreviewFetch } from "./sitePreviews";

vi.mock("./linkPictureEncoder", () => ({ encodeIcon: vi.fn(), encodePicture: vi.fn() }));

const ICON = "data:image/webp;base64,AAAA";
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A web where only these addresses answer. */
function web(answers: Record<string, string | object | Partial<LinkPreviewFetchResult>>): LinkPreviewFetch {
    return vi.fn(async (url: string) => {
        const answer = answers[url];
        if (answer === undefined) return { status: 404, url, contentType: "text/html", body: new Uint8Array() };
        if (typeof answer === "string") {
            const body = bytes(`<html><head>${answer}</head><body></body></html>`);
            return { status: 200, url, contentType: "text/html", body };
        }
        if ("contentType" in answer) return { status: 200, url, body: bytes("x"), ...answer } as LinkPreviewFetchResult;
        return { status: 200, url, contentType: "application/json", body: bytes(JSON.stringify(answer)) };
    });
}
const picture = { contentType: "image/png" };
const og = (tags: Record<string, string>): string =>
    Object.entries(tags)
        .map(([name, content]) => `<meta property="og:${name}" content="${content}">`)
        .join("");

describe("makeLinkPreview", () => {
    beforeEach(() => {
        const blob = new Blob(["x"], { type: "image/webp" });
        vi.mocked(encodePicture).mockResolvedValue({ blob, width: 960, height: 540, blurhash: "hash" });
        vi.mocked(encodeIcon).mockResolvedValue(ICON);
    });
    afterEach(() => vi.resetAllMocks());

    it("makes a preview from a page, its picture and its icon", async () => {
        const url = "https://example.org/a";
        const fetch = web({
            [url]: og({ title: "A page", description: "About it", image: "https://example.org/p.png" }),
            "https://example.org/p.png": picture,
            "https://example.org/favicon.ico": picture,
        });
        await expect(makeLinkPreview(url, fetch)).resolves.toMatchObject({
            title: "A page",
            description: "About it",
            icon: ICON,
            image: { width: 960, height: 540, blurhash: "hash", mimetype: "image/webp", size: 1 },
        });
    });

    it("goes on without a picture that is too small, broken or gone", async () => {
        const url = "https://example.org/a";
        const page = og({ title: "A page", description: "About it", image: "https://example.org/p.png" });
        vi.mocked(encodePicture).mockResolvedValueOnce({ blob: new Blob(), width: 1, height: 1, blurhash: "" });
        const small = await makeLinkPreview(url, web({ [url]: page, "https://example.org/p.png": picture }));
        expect(small).toMatchObject({ title: "A page", image: undefined, icon: undefined });
        vi.mocked(encodePicture).mockRejectedValueOnce(new Error("Broken"));
        const broken = await makeLinkPreview(url, web({ [url]: page, "https://example.org/p.png": picture }));
        expect(broken).toMatchObject({ title: "A page", image: undefined });
    });

    it("has none for a page that refuses, or that only says its own name", async () => {
        await expect(makeLinkPreview("https://example.org/", web({}))).resolves.toBeNull();
        const page = { "https://www.google.com/": "<title>Google</title>" };
        await expect(makeLinkPreview("https://www.google.com/", web(page))).resolves.toBeNull();
    });

    it("fails when the site cannot be reached, which is not the same as having none", async () => {
        const fetch = vi.fn().mockRejectedValue(new Error("Took too long"));
        await expect(makeLinkPreview("https://example.org/", fetch)).rejects.toThrow("Took too long");
    });

    it("shows a link to a picture as that picture", async () => {
        const url = "https://example.org/my%20cat.png";
        await expect(makeLinkPreview(url, web({ [url]: picture }))).resolves.toMatchObject({
            title: "my cat.png",
            image: { width: 960 },
        });
    });

    it("does not repeat the description or the author", async () => {
        const url = "https://example.org/a";
        const page = `${og({ title: "Ann (@ann)", description: "ann (@ann)", image: "https://example.org/p.png" })}
            <meta name="author" content="Ann">`;
        const preview = await makeLinkPreview(url, web({ [url]: page, "https://example.org/p.png": picture }));
        expect(preview).toMatchObject({ title: "Ann (@ann)", description: undefined, author: undefined });
    });

    it("asks YouTube's own service, and cuts the bars off its smaller pictures", async () => {
        const fetch = web({
            "https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ": {
                title: "Never Gonna Give You Up",
                author_name: "Rick Astley",
            },
            "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg": picture,
        });
        await expect(makeLinkPreview("https://youtu.be/dQw4w9WgXcQ", fetch)).resolves.toMatchObject({
            title: "Never Gonna Give You Up",
            author: "Rick Astley",
            video: true,
        });
        expect(encodePicture).toHaveBeenCalledWith(expect.anything(), "image/png", 16 / 9);
        // The page itself is not needed.
        expect(fetch).not.toHaveBeenCalledWith("https://youtu.be/dQw4w9WgXcQ", expect.anything());
    });

    it.each([
        [
            "https://soundcloud.com/forss/flickermood",
            "https://soundcloud.com/oembed?format=json&url=https%3A%2F%2Fsoundcloud.com%2Fforss%2Fflickermood",
            { title: "Flickermood by Forss", author_name: "Forss", thumbnail_url: "https://i1.sndcdn.com/a.jpg" },
            { title: "Flickermood by Forss", author: undefined },
        ],
        [
            "https://www.npmjs.com/package/@types/node",
            "https://registry.npmjs.org/@types%2fnode/latest",
            { version: "25.9.3", description: "Types for Node" },
            { title: "@types/node 25.9.3", description: "Types for Node" },
        ],
        [
            "https://stackoverflow.com/questions/11227809/why",
            "https://api.stackexchange.com/2.3/questions/11227809?site=stackoverflow",
            { items: [{ title: "Why &quot;sorted&quot;?", owner: { display_name: "Ann" } }] },
            { title: 'Why "sorted"?', author: "Ann" },
        ],
    ])("asks the service of %s", async (url, service, answer, expected) => {
        const fetch = web({ [service]: answer, "https://i1.sndcdn.com/a.jpg": picture });
        const preview = await makeLinkPreview(url, fetch);
        // A title alone is enough, as it is not the name of the site.
        expect(preview).toMatchObject(expected);
        expect(fetch).not.toHaveBeenCalledWith(url, "page");
    });

    it("reads the page when a service does not answer", async () => {
        const url = "https://www.npmjs.com/package/react";
        const page = { [url]: og({ title: "react", description: "A library" }) };
        await expect(makeLinkPreview(url, web(page))).resolves.toMatchObject({ title: "react" });
    });

    it.each([
        [
            "https://www.instagram.com/p/BsOGulcndj-/",
            { title: "Ann on Instagram: &quot;Hello there&quot;", description: "3 likes" },
            { title: "Ann", description: "Hello there" },
        ],
        [
            "https://www.instagram.com/natgeo/",
            { title: "National Geographic (@natgeo) • Instagram photos and videos", description: "Many followers" },
            { title: "National Geographic (@natgeo)" },
        ],
        [
            "https://x.com/jack/status/20",
            { title: "jack (@jack) on X", description: "just setting up my twttr" },
            { title: "jack (@jack)", description: "just setting up my twttr" },
        ],
        [
            "https://www.threads.net/@ann/post/abc",
            { title: "Ann (@ann) on Threads", description: "Hi" },
            { title: "Ann (@ann)" },
        ],
        [
            "https://www.tiktok.com/@ann/video/1",
            { title: "Watch now! TikTok · Ann", description: "My dog", image: "https://example.org/p.png" },
            { title: "My dog", author: "Ann", description: undefined, video: true },
        ],
        [
            "https://clips.twitch.tv/Abc",
            { title: "A goal - ann on Twitch", description: "Watch", type: "video.other" },
            { title: "A goal", author: "ann", description: undefined, video: true },
        ],
    ])("says who posted what on %s", async (url, tags, expected) => {
        const fetch = web({ [url]: og(tags), "https://example.org/p.png": picture });
        await expect(makeLinkPreview(url, fetch)).resolves.toMatchObject(expected);
    });

    it("reads posts on Reddit where their pictures are", async () => {
        const page = { "https://old.reddit.com/r/pics/comments/a/b": og({ title: "A post", description: "x" }) };
        const url = "https://www.reddit.com/r/pics/comments/a/b";
        await expect(makeLinkPreview(url, web(page))).resolves.toMatchObject({ title: "A post" });
    });
});

describe("devicePreviews", () => {
    afterEach(() => {
        unmockPlatformPeg();
        vi.restoreAllMocks();
    });

    it("is only there on platforms that can", () => {
        mockPlatformPeg();
        expect(devicePreviews()).toBeUndefined();
    });

    it("reads a page once, unless that failed", async () => {
        vi.spyOn(BasePlatform.prototype, "canFetchLinkPreviews", "get").mockReturnValue(true);
        const fetch = vi.fn(web({ "https://example.org/once": og({ title: "Once", description: "x" }) }));
        fetch.mockRejectedValueOnce(new Error("Offline"));
        mockPlatformPeg({ fetchForLinkPreview: fetch });
        const make = devicePreviews()!;
        await expect(make("https://example.org/once")).rejects.toThrow("Offline");
        await expect(make("https://example.org/once")).resolves.toMatchObject({ title: "Once" });
        const calls = fetch.mock.calls.length;
        await make("https://example.org/once");
        expect(fetch).toHaveBeenCalledTimes(calls);
    });
});
