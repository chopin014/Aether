import { describe, expect, it } from "vitest";
import { type IPreviewUrlResponse } from "matrix-js-sdk/src/matrix";

import { type LinkPreview } from "./LinkPreview";
import { readHomeserverPreview } from "./homeserverPreview";

const URL_A = "https://example.org/a";
/** Homeservers do not always answer what they should. */
const read = (og: Record<string, unknown>): LinkPreview | null =>
    readHomeserverPreview(URL_A, og as IPreviewUrlResponse);

describe("readHomeserverPreview", () => {
    it("reads a page", () => {
        expect(
            read({
                "og:title": "Cats &amp; dogs",
                "og:description": "About &quot;pets&quot;",
                "og:type": "article",
                "article:author": "Ann",
                "og:image": "mxc://example.org/p",
                "og:image:width": "1200",
                "og:image:height": 630,
                "og:image:type": "image/png",
                "og:image:alt": "A cat",
                "matrix:image:size": 50_000,
            }),
        ).toEqual({
            title: "Cats & dogs",
            description: 'About "pets"',
            author: "Ann",
            video: undefined,
            image: {
                mxc: "mxc://example.org/p",
                width: 1200,
                height: 630,
                size: 50_000,
                mimetype: "image/png",
                alt: "A cat",
            },
        });
    });

    it("has nothing to say when the page adds nothing to the link", () => {
        expect(read({})).toBeNull();
        expect(read({ "og:title": URL_A })).toBeNull();
        expect(read({ "og:site_name": "example.org" })).toBeNull();
    });

    it("uses the description when there is no title", () => {
        expect(read({ "og:description": "About pets" })).toMatchObject({
            title: "About pets",
            description: undefined,
        });
    });

    it("does not say the same twice", () => {
        const og = { "og:title": "Pets", "og:description": "pets", "article:author": "Ann" };
        expect(read(og)).toMatchObject({ title: "Pets", description: undefined });
    });

    it("leaves out an author that is an address", () => {
        const og = { "og:title": "Pets", "og:type": "article", "article:author": "https://facebook.com/ann" };
        expect(read(og)?.author).toBeUndefined();
    });

    it.each([{ "og:image:width": 32 }, { "og:image:height": 32 }, { "matrix:image:size": 900 }])(
        "takes a small picture for the site's icon: %o",
        (size) => {
            const preview = read({ "og:title": "A", "og:image": "mxc://a/b", ...size });
            expect(preview).toMatchObject({ icon: "mxc://a/b" });
            expect(preview!.image).toBeUndefined();
        },
    );
});
