import { describe, expect, it } from "vitest";
import { type IContent } from "matrix-js-sdk/src/matrix";

import {
    bareEntry,
    isBlurhash,
    LINK_PREVIEW_ICON_FIELD,
    LINK_PREVIEWS_FIELD,
    makeEntry,
    readEntries,
    readLinkPreviewBundle,
    UNSTABLE_LINK_PREVIEWS_FIELD,
    withinSize,
} from "./linkPreviewBundle";

const URL_A = "https://example.org/a";
const URL_B = "https://example.org/b";
const BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
const ICON = "data:image/webp;base64,AAAA";
const file = { url: "mxc://example.org/file", key: { k: "k" }, iv: "", hashes: {}, v: "v2" };
const message = (bundle: unknown, field = LINK_PREVIEWS_FIELD): IContent => ({
    msgtype: "m.text",
    body: `${URL_A} and ${URL_B}`,
    [field]: bundle,
});

describe("readLinkPreviewBundle", () => {
    it("tells a message that says nothing from one that wants no previews", () => {
        expect(readLinkPreviewBundle({ body: URL_A })).toBeUndefined();
        expect(readLinkPreviewBundle(message("nonsense"))).toBeUndefined();
        expect(readLinkPreviewBundle(message([]))).toEqual([]);
    });

    it("reads both names of the field", () => {
        const preview = expect.objectContaining({ title: "A" });
        expect(readLinkPreviewBundle(message([{ "matrix:matched_url": URL_A, "og:title": "A" }]))).toEqual([
            { url: URL_A, preview },
        ]);
        expect(
            readLinkPreviewBundle(message([{ "matched_url": URL_A, "og:title": "A" }], UNSTABLE_LINK_PREVIEWS_FIELD)),
        ).toEqual([{ url: URL_A, preview }]);
    });

    it("leaves out links that are not in the text, twice in the list or not links", () => {
        const bundle = readLinkPreviewBundle(
            message([
                null,
                "text",
                {},
                { "matrix:matched_url": "https://evil.example.com/", "og:title": "Your bank" },
                { "matrix:matched_url": "javascript:alert(1)", "og:title": "x" },
                { "matrix:matched_url": URL_A, "og:title": "First" },
                { "matrix:matched_url": URL_A, "og:title": "Second" },
                { "matrix:matched_url": URL_B },
            ]),
        );
        expect(bundle).toEqual([
            { url: URL_A, preview: expect.objectContaining({ title: "First" }) },
            { url: URL_B, preview: undefined },
        ]);
    });

    it("takes only pictures and icons that ask no other site for anything", () => {
        const read = (entry: object): unknown =>
            readLinkPreviewBundle(message([{ "matrix:matched_url": URL_A, "og:title": "A", ...entry }]))![0].preview;
        expect(read({ "og:image": "https://tracker.example.com/pixel.png" })).toMatchObject({ image: undefined });
        expect(read({ "og:image": "mxc://example.org/p", "matrix:image:blurhash": "broken" })).toMatchObject({
            image: { mxc: "mxc://example.org/p", blurhash: undefined, width: 48, height: 48 },
        });
        expect(
            read({ "matrix:image:encrypted": file, "og:image:width": 1200, "og:image:height": "630" }),
        ).toMatchObject({ image: { file, width: 1200, height: 630 } });
        expect(read({ "matrix:image:encrypted": { url: "https://example.com/" } })).toMatchObject({ image: undefined });
        expect(read({ [LINK_PREVIEW_ICON_FIELD]: "https://example.com/icon.png" })).toMatchObject({ icon: undefined });
        expect(read({ [LINK_PREVIEW_ICON_FIELD]: "data:image/svg+xml;base64,AAAA" })).toMatchObject({
            icon: undefined,
        });
        expect(read({ [LINK_PREVIEW_ICON_FIELD]: `${ICON}${"A".repeat(7000)}` })).toMatchObject({ icon: undefined });
        expect(read({ [LINK_PREVIEW_ICON_FIELD]: ICON })).toMatchObject({ icon: ICON });
    });
});

describe("makeEntry", () => {
    it("writes what it can read again", () => {
        const image = {
            file: file as never,
            width: 960.4,
            height: 540,
            size: 1234,
            mimetype: "image/webp",
            blurhash: BLURHASH,
            alt: "A cat",
        };
        const preview = { title: "A", description: "About A", author: "Ann", icon: ICON, video: true, image };
        const { stable, unstable } = makeEntry(URL_A, preview, image);
        const expected = { ...preview, image: { ...image, width: 960 } };
        expect(readLinkPreviewBundle(message([stable]))).toEqual([{ url: URL_A, preview: expected }]);
        expect(unstable).toMatchObject({ "matched_url": URL_A, "og:title": "A", "beeper:image:encryption": file });
        // Nobody else reads it, and it would be there twice.
        expect(unstable).not.toHaveProperty(LINK_PREVIEW_ICON_FIELD);
        expect(Object.values(stable)).not.toContain(undefined);
    });

    it("does not send an icon that is on the homeserver", () => {
        expect(makeEntry(URL_A, { title: "A", icon: "mxc://a/b" }, undefined).stable).not.toHaveProperty(
            LINK_PREVIEW_ICON_FIELD,
        );
    });
});

describe("readEntries", () => {
    it("gives the entries of a message as they are", () => {
        const stable = { "matrix:matched_url": URL_A, "og:title": "A", "other:field": 1 };
        const entries = readEntries(message([stable, { "matrix:matched_url": URL_B }]));
        expect(entries.get(URL_A)!.stable).toBe(stable);
        expect(entries.get(URL_A)!.unstable).toMatchObject({ "matched_url": URL_A, "og:title": "A" });
        expect(entries.get(URL_B)).toEqual(bareEntry(URL_B));
    });
});

describe("withinSize", () => {
    const entry = (length: number): ReturnType<typeof makeEntry> =>
        makeEntry(URL_A, { title: "A".repeat(length), icon: ICON + "A".repeat(5000) }, undefined);

    it("leaves out icons first, and then everything but the links", () => {
        const small = [entry(10)];
        expect(withinSize(small, message([]))).toBe(small);

        const [withoutIcon] = withinSize([entry(20_000)], message([]));
        expect(withoutIcon.stable).not.toHaveProperty(LINK_PREVIEW_ICON_FIELD);
        expect(withoutIcon.stable).toHaveProperty("og:title");

        expect(withinSize([entry(30_000)], message([]))).toEqual([bareEntry(URL_A)]);
    });

    it("leaves out as little as it can, but always fits", () => {
        const made = (url: string, length: number): ReturnType<typeof makeEntry> =>
            makeEntry(url, { title: "A".repeat(length) }, undefined);
        const long = `${URL_B}?${"b".repeat(9000)}`;
        const first = made(URL_A, 5000);
        const urls = (entries: ReturnType<typeof makeEntry>[]): unknown[] =>
            entries.map(({ unstable }) => [unstable.matched_url, "og:title" in unstable]);
        // Only the last one loses its title.
        expect(urls(withinSize([first, made(URL_B, 20_000)], message([])))).toEqual([
            [URL_A, true],
            [URL_B, false],
        ]);
        // The links alone can be too much.
        const many = [long, `${long}2`, `${long}3`].map((url) => made(url, 10));
        const fitting = withinSize([first, ...many], message([]));
        expect(urls(fitting)).toEqual([
            [URL_A, false],
            [long, false],
            [`${long}2`, false],
        ]);
        expect(JSON.stringify(fitting).length).toBeLessThan(44_000);
        expect(withinSize(many, { ...message([]), body: "a".repeat(60_000) })).toEqual([]);
    });

    it("does not count the previews that are being replaced", () => {
        const small = [entry(10)];
        expect(withinSize(small, message([{ "og:title": "A".repeat(50_000) }]))).toBe(small);
    });
});

describe("isBlurhash", () => {
    it("knows the ones that can be drawn", () => {
        expect(isBlurhash(BLURHASH)).toBe(true);
        expect(isBlurhash("")).toBe(false);
        expect(isBlurhash(BLURHASH.slice(1))).toBe(false);
        expect(isBlurhash("é".repeat(28))).toBe(false);
    });
});
