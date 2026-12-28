// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import { decodePage, type PageDescription, readPage } from "./readPage";

const read = (head: string, url = "https://example.org/blog/post"): PageDescription =>
    readPage(url, `<html><head>${head}</head><body></body></html>`);
const meta = (tags: Record<string, string>): string =>
    Object.entries(tags)
        .map(([name, content]) => `<meta property="${name}" content="${content}">`)
        .join("");

describe("readPage", () => {
    it("reads OpenGraph", () => {
        const page = read(
            meta({
                "og:title": "A post | Example",
                "og:site_name": "Example",
                "og:description": "About &amp; more",
                "article:author": "Ann",
                "og:image": "/a.png",
                "og:image:width": "1200",
                "og:image:height": "630",
                "og:image:alt": "A cat",
                "twitter:image": "https://cdn.example.org/b.png",
            }),
        );
        expect(page).toMatchObject({
            title: "A post",
            description: "About & more",
            author: "Ann",
            siteName: "Example",
            video: undefined,
            pictures: [
                { url: "https://example.org/a.png", width: 1200, height: 630, alt: "A cat" },
                { url: "https://cdn.example.org/b.png" },
            ],
        });
    });

    it("takes what plain pages have, and the first of several tags", () => {
        expect(
            read(`<title>Plain</title><meta name="description" content="One"><meta name="description" content="Two">`),
        ).toMatchObject({ title: "Plain", description: "One", pictures: [] });
    });

    it.each([
        ["Home \\ Anthropic", "Anthropic", "Anthropic"],
        ["Home", "Example", "Example"],
        ["Página inicial | Exemplo", "", "Exemplo"],
        ["Live on Example", "Example", "Live on Example"],
        ["Homepage design tips", "Example", "Homepage design tips"],
    ])("makes something useful out of the title %s", (title, site, expected) => {
        expect(read(`<title>${title}</title>${meta({ "og:site_name": site })}`).title).toBe(expected);
    });

    it("leaves out authors and pictures that are something else", () => {
        const page = read(meta({ "article:author": "https://facebook.com/ann", "og:image": "javascript:alert(1)" }));
        expect(page.author).toBeUndefined();
        expect(page.pictures).toEqual([]);
    });

    it("puts the icon that fits best first", () => {
        expect(
            read(`<base href="https://cdn.example.org/x/">
                <link rel="icon" sizes="16x16" href="16.png">
                <link rel="icon" sizes="512x512" href="512.png">
                <link rel="icon" sizes="48x48" href="48.png">
                <link rel="apple-touch-icon" href="apple.png">
                <link rel="stylesheet" href="x.css">`).icons,
        ).toEqual([
            "https://cdn.example.org/x/48.png",
            "https://cdn.example.org/x/512.png",
            "https://cdn.example.org/x/apple.png",
            "https://cdn.example.org/x/16.png",
            "https://cdn.example.org/favicon.ico",
        ]);
    });
});

describe("decodePage", () => {
    const latin1 = Uint8Array.from("<meta charset=iso-8859-1>é", (char) => char.charCodeAt(0));

    it("goes by what the site says, then by the page", () => {
        expect(decodePage(latin1, "text/html")).toContain("é");
        expect(decodePage(latin1, "text/html; charset=windows-1252")).toContain("é");
        expect(decodePage(new TextEncoder().encode("é"), "text/html")).toBe("é");
        expect(decodePage(new TextEncoder().encode("é"), "text/html; charset=nonsense")).toBe("é");
    });
});
