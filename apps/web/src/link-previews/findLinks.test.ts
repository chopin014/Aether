// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import { findLinks, findLinksInText, textOfHtml } from "./findLinks";

describe("findLinks", () => {
    const find = (html: string): string[] => {
        const element = document.createElement("div");
        element.innerHTML = html;
        return findLinks(element);
    };

    it("finds each link once, in order", () => {
        expect(
            find(`<p><a href="https://b.org/1">https://b.org/1</a> <b><a href="https://a.org/">words</a></b>
                <a href="https://b.org/1">again</a></p>`),
        ).toEqual(["https://b.org/1", "https://a.org/"]);
    });

    it("skips code, quotes, names of sites and links to people", () => {
        expect(
            find(`<pre><a href="https://a.org/1">https://a.org/1</a></pre><code><a href="https://a.org/2">x/</a></code>
                <blockquote><a href="https://a.org/3">https://a.org/3</a></blockquote>
                <a href="https://a.org">a.org</a>
                <a href="https://matrix.to/#/@ann:a.org">Ann/</a> <a href="mailto:ann@a.org">ann/</a> <a>nothing</a>`),
        ).toEqual([]);
    });
});

describe("findLinksInText", () => {
    it("finds links with their protocol, outside of code", () => {
        expect(
            findLinksInText(
                "https://a.org/1 a.org/2 `https://a.org/3` http://localhost/ ```\nhttps://a.org/4\n``` https://a.org/1",
            ),
        ).toEqual(["https://a.org/1"]);
    });

    it("can leave out one that is still being typed", () => {
        expect(findLinksInText("https://a.org/1", true)).toEqual([]);
        expect(findLinksInText("https://a.org/1 ", true)).toEqual(["https://a.org/1"]);
    });
});

describe("textOfHtml", () => {
    it("keeps lines apart and leaves out code", () => {
        expect(
            textOfHtml("<p>one</p><p>two<br>three <code>four</code></p>")
                .split("\n")
                .map((s) => s.trim()),
        ).toEqual(["one", "two", "three", ""]);
    });
});
