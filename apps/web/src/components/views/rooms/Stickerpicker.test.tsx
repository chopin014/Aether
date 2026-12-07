/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "test-utils-rtl";
import { Room } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import Stickerpicker from "./Stickerpicker";
import { ImagePackStore } from "../../../stores/image-packs/ImagePackStore";
import { readPack } from "../../../stores/image-packs/imagePackEvents";
import { SDKContext } from "../../../contexts/SDKContext";
import { SDKContextClass } from "../../../contexts/SDKContextClass";

describe("Stickerpicker", () => {
    const renderPicker = (stickers: boolean): void => {
        const client = stubClient();
        const room = new Room("!r:hs", client, client.getSafeUserId());
        const pack = readPack(
            { pack: { display_name: "Club" }, images: { gg: { url: "mxc://hs/gg", usage: ["sticker"] } } },
            "p",
        )!;
        vi.spyOn(ImagePackStore, "instance", "get").mockReturnValue({
            getPacks: () => (stickers ? [pack] : []),
            getImages: () => (stickers ? [{ image: pack.images[0], pack }] : []),
            onRemotePackFetched: () => () => {},
        } as unknown as ImagePackStore);
        render(
            <SDKContext.Provider value={SDKContextClass.instance}>
                <Stickerpicker room={room} isStickerPickerOpen={true} setStickerPickerOpen={vi.fn()} />
            </SDKContext.Provider>,
        );
    };

    it("offers the room's pack stickers when it has some", () => {
        renderPicker(true);
        expect(screen.getByRole("searchbox", { name: "Search stickers" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: ":gg:" })).toBeInTheDocument();
    });

    it("keeps the sticker widget's prompt when there are no pack stickers", () => {
        renderPicker(false);
        expect(screen.queryByRole("searchbox", { name: "Search stickers" })).not.toBeInTheDocument();
        expect(screen.getByText("You don't currently have any stickerpacks enabled")).toBeInTheDocument();
    });
});
