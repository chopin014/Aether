/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { Room } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { StickerPickerViewModel } from "./StickerPickerViewModel";
import { type ImagePackStore } from "../../stores/image-packs/ImagePackStore";
import { type ImagePack, readPack } from "../../stores/image-packs/imagePackEvents";
import defaultDispatcher from "../../dispatcher/dispatcher";

vi.mock("../../stores/image-packs/emoteMedia", () => ({
    emoteImageUrl: (url: string) => `https://media/${url.slice("mxc://".length)}`,
}));

describe("StickerPickerViewModel", () => {
    let room: Room;
    let packs: ImagePack[];
    let fetched: () => void;
    let unsubscribe: Mock<() => void>;
    let store: ImagePackStore;
    let onSent: Mock<() => void>;

    beforeEach(() => {
        const client = stubClient();
        room = new Room("!r:hs", client, client.getSafeUserId());
        packs = [
            readPack(
                {
                    pack: { display_name: "Gaming Club", avatar_url: "mxc://hs/icon" },
                    images: {
                        gg: {
                            url: "mxc://hs/gg",
                            body: "good game",
                            usage: ["sticker"],
                            info: { w: 256, h: 256, mimetype: "image/webp" },
                        },
                        smile: { url: "mxc://hs/smile", usage: ["emoticon"] },
                        wave: { url: "mxc://hs/wave" },
                    },
                },
                "!server:hs|",
                "!server:hs",
                "",
            )!,
            readPack({ pack: { usage: ["emoticon"] }, images: { only_emoji: { url: "mxc://hs/e" } } }, "user")!,
        ];
        unsubscribe = vi.fn<() => void>();
        store = {
            getPacks: vi.fn(() => packs),
            getImages: vi.fn(() => []),
            onRemotePackFetched: vi.fn((listener: () => void) => {
                fetched = listener;
                return unsubscribe;
            }),
        } as unknown as ImagePackStore;
        onSent = vi.fn<() => void>();
    });

    const create = (): StickerPickerViewModel =>
        new StickerPickerViewModel({ room, threadId: "$thread", store, onSent });

    it("lists the stickers of each pack, leaving emoji-only images and packs out", () => {
        const vm = create();
        expect(store.getPacks).toHaveBeenCalledWith("!r:hs");
        expect(vm.getSnapshot()).toEqual({
            query: "",
            categories: [
                {
                    id: "!server:hs|",
                    name: "Gaming Club",
                    iconUrl: "https://media/hs/icon",
                    stickers: [
                        { key: "gg", shortcode: "gg", description: "good game", imageUrl: "https://media/hs/gg" },
                        { key: "wave", shortcode: "wave", description: undefined, imageUrl: "https://media/hs/wave" },
                    ],
                },
            ],
        });
    });

    it("searches shortcodes and descriptions", () => {
        const vm = create();
        vm.setQuery(" GOOD ");
        expect(vm.getSnapshot().query).toBe(" GOOD ");
        expect(vm.getSnapshot().categories[0].stickers.map((sticker) => sticker.key)).toEqual(["gg"]);
        vm.setQuery("nothing");
        expect(vm.getSnapshot().categories).toEqual([]);
    });

    it("sends the chosen sticker to the room view with its details, then closes", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        create().sendSticker("!server:hs|", "gg");
        expect(dispatch).toHaveBeenCalledWith({
            action: "post_sticker_message",
            data: {
                content: { url: "mxc://hs/gg", info: { w: 256, h: 256, mimetype: "image/webp" } },
                description: "good game",
                name: "gg",
                threadId: "$thread",
            },
        });
        expect(onSent).toHaveBeenCalled();
    });

    it("sends nothing for a sticker that is gone or only an emoji", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        const vm = create();
        vm.sendSticker("!server:hs|", "missing");
        vm.sendSticker("!server:hs|", "smile");
        expect(dispatch).not.toHaveBeenCalled();
        expect(onSent).not.toHaveBeenCalled();
    });

    it("adds packs that arrive later, and stops listening when disposed", () => {
        const vm = create();
        packs.push(
            readPack({ images: { far: { url: "mxc://hs/far", usage: ["sticker"] } } }, "!far:hs|", "!far:hs", "")!,
        );
        fetched();
        expect(vm.getSnapshot().categories.map((category) => category.id)).toEqual(["!server:hs|", "!far:hs|"]);
        vm.dispose();
        expect(unsubscribe).toHaveBeenCalled();
    });

    it("says whether a room has stickers", () => {
        vi.mocked(store.getImages).mockReturnValueOnce([{ image: packs[0].images[0], pack: packs[0] }]);
        expect(StickerPickerViewModel.hasStickers(store, "!r:hs")).toBe(true);
        expect(store.getImages).toHaveBeenCalledWith("!r:hs", "sticker");
        expect(StickerPickerViewModel.hasStickers(store, "!r:hs")).toBe(false);
        vi.mocked(store.getImages).mockImplementationOnce(() => {
            throw new Error("no client");
        });
        expect(StickerPickerViewModel.hasStickers(store, "!r:hs")).toBe(false);
    });
});
