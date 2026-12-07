/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { readEnabledPacks, readPack } from "./imagePackEvents";

describe("readPack", () => {
    it("reads a pack's details and images in order", () => {
        const pack = readPack(
            {
                pack: { display_name: "Server emoji", avatar_url: "mxc://hs/icon", attribution: "Art team" },
                images: {
                    party: { url: "mxc://hs/party", body: "a parrot", info: { w: 64, h: 64, is_animated: true } },
                    gg: { url: "mxc://hs/gg", usage: ["sticker"] },
                },
            },
            "!r|k",
            "!r",
            "k",
        );
        expect(pack).toMatchObject({
            id: "!r|k",
            roomId: "!r",
            stateKey: "k",
            displayName: "Server emoji",
            avatarUrl: "mxc://hs/icon",
            attribution: "Art team",
        });
        expect(pack!.images.map((image) => image.shortcode)).toEqual(["party", "gg"]);
        expect(pack!.images[0]).toMatchObject({ url: "mxc://hs/party", body: "a parrot" });
        expect(pack!.images[0].info).toEqual({ w: 64, h: 64, isAnimated: true });
        expect([...pack!.images[0].usage]).toEqual(["emoticon", "sticker"]);
        expect([...pack!.images[1].usage]).toEqual(["sticker"]);
    });

    it("gives images the pack's usage unless they have their own", () => {
        const pack = readPack(
            {
                pack: { usage: ["emoticon"] },
                images: { a: { url: "mxc://hs/a" }, b: { url: "mxc://hs/b", usage: [] } },
            },
            "p",
        );
        expect(pack!.images.map((image) => [...image.usage])).toEqual([["emoticon"], ["emoticon"]]);
    });

    it("skips images without an mxc URL and shortcodes no one could type", () => {
        const pack = readPack(
            {
                images: {
                    "web": { url: "https://example.com/a.png" },
                    "has space": { url: "mxc://hs/a" },
                    "has:colon": { url: "mxc://hs/a" },
                    "nothing": "not an object",
                    "kept.dot": { url: "mxc://hs/kept" },
                },
            },
            "p",
        );
        expect(pack!.images.map((image) => image.shortcode)).toEqual(["kept.dot"]);
    });

    it("reads nothing from a pack with no usable image", () => {
        expect(readPack({ images: {} }, "p")).toBeUndefined();
        expect(readPack({ images: { a: { url: "nope" } } }, "p")).toBeUndefined();
        expect(readPack(null, "p")).toBeUndefined();
        expect(readPack("x", "p")).toBeUndefined();
    });

    it("drops pack details of the wrong type", () => {
        const pack = readPack(
            { pack: { display_name: 5, avatar_url: "https://x/y" }, images: { a: { url: "mxc://hs/a" } } },
            "p",
        );
        expect(pack!.displayName).toBeUndefined();
        expect(pack!.avatarUrl).toBeUndefined();
    });
});

describe("readEnabledPacks", () => {
    it("merges the stable and the older account data without duplicates", () => {
        expect(
            readEnabledPacks(
                { rooms: { "!a:hs": { "": {}, "extra": {} } } },
                { rooms: { "!a:hs": { "": {} }, "!b:hs": { k: {} }, "#alias:hs": { k: {} } } },
                undefined,
            ),
        ).toEqual([
            { roomId: "!a:hs", stateKey: "" },
            { roomId: "!a:hs", stateKey: "extra" },
            { roomId: "!b:hs", stateKey: "k" },
        ]);
    });

    it("reads nothing from malformed content", () => {
        expect(readEnabledPacks({ rooms: "x" }, { rooms: { "!a:hs": "x" } }, null)).toEqual([]);
    });
});
