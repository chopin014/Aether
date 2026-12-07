/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { customEmojiCategories } from "./customEmojiCategories";
import { readPack } from "../stores/image-packs/imagePackEvents";

vi.mock("../stores/image-packs/emoteMedia", () => ({
    emoteImageUrl: (url: string) => `https://media/${url.slice("mxc://".length)}`,
}));

const client = {
    getRoom: (roomId: string) => (roomId === "!server:hs" ? { name: "Gaming" } : null),
} as unknown as MatrixClient;

describe("customEmojiCategories", () => {
    it("makes a category of each pack's emoji, keyed by their mxc URL, leaving stickers out", () => {
        const server = readPack(
            {
                pack: { avatar_url: "mxc://hs/icon" },
                images: {
                    gg: { url: "mxc://hs/gg" },
                    big: { url: "mxc://hs/big", usage: ["sticker"] },
                },
            },
            "!server:hs|",
            "!server:hs",
            "",
        )!;
        const mine = readPack({ images: { wave: { url: "mxc://hs/wave" } } }, "user")!;
        const stickersOnly = readPack(
            { pack: { usage: ["sticker"] }, images: { s: { url: "mxc://hs/s" } } },
            "!r|s",
            "!r",
            "s",
        )!;

        expect(customEmojiCategories([mine, server, stickersOnly], client)).toEqual([
            {
                id: "user",
                name: "Your emoji",
                iconUrl: undefined,
                emojis: [{ key: "mxc://hs/wave", shortcode: "wave", imageUrl: "https://media/hs/wave" }],
            },
            {
                id: "!server:hs|",
                name: "Gaming",
                iconUrl: "https://media/hs/icon",
                emojis: [{ key: "mxc://hs/gg", shortcode: "gg", imageUrl: "https://media/hs/gg" }],
            },
        ]);
    });
});
