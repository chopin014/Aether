/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "test-utils-rtl";
import userEvent from "@testing-library/user-event";
import { stubClient } from "test-utils";

import { EmojiPickerWithRecents } from "./EmojiPickerWithRecents";
import { getKeyBindingsManager } from "../KeyBindingsManager";
import { ImagePackStore } from "../stores/image-packs/ImagePackStore";
import { type ImagePack, readPack } from "../stores/image-packs/imagePackEvents";

describe("EmojiPickerWithRecents", () => {
    it("passes the selected emoji through to the picker", () => {
        render(<EmojiPickerWithRecents onChoose={() => true} onFinished={vi.fn()} selectedEmojis={new Set(["🎉"])} />);

        expect(screen.getByRole("checkbox", { name: "🎉" })).toHaveAttribute("aria-checked", "true");
        expect(screen.getByRole("checkbox", { name: "🚀" })).toHaveAttribute("aria-checked", "false");
    });

    it("resolves keyboard actions using the app's keybindings", async () => {
        const getAccessibilityAction = vi.spyOn(getKeyBindingsManager(), "getAccessibilityAction");
        render(<EmojiPickerWithRecents onChoose={() => true} onFinished={vi.fn()} />);

        screen.getByRole("button", { name: "🎉" }).focus();
        await userEvent.keyboard("[ArrowRight]");

        expect(getAccessibilityAction).toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "😕" })).toHaveFocus();
    });

    describe("custom emoji", () => {
        const setUpPacks = (): { packs: ImagePack[]; fetched: () => void } => {
            stubClient();
            const packs = [
                readPack({ pack: { display_name: "Server" }, images: { gg: { url: "mxc://hs/gg" } } }, "p")!,
            ];
            let listener = (): void => {};
            vi.spyOn(ImagePackStore, "instance", "get").mockReturnValue({
                getPacks: () => packs,
                onRemotePackFetched: (fn: () => void) => {
                    listener = fn;
                    return () => {};
                },
            } as unknown as ImagePackStore);
            return { packs, fetched: () => listener() };
        };

        it("offers the packs' emoji, first", () => {
            setUpPacks();
            render(<EmojiPickerWithRecents onChoose={() => true} onFinished={vi.fn()} />);

            // The grid itself only draws in a real browser; the shared picker's own tests cover choosing.
            const tab = screen.getByRole("tab", { name: "Server" });
            expect(tab).toHaveAttribute("aria-selected", "true");
            expect(tab.querySelector("img")?.getAttribute("src")).toContain("/hs/gg");
        });

        it("adds a pack fetched while it is open", () => {
            const { packs, fetched } = setUpPacks();
            render(<EmojiPickerWithRecents onChoose={() => true} onFinished={vi.fn()} />);

            packs.push(readPack({ pack: { display_name: "Far" }, images: { far: { url: "mxc://hs/far" } } }, "q")!);
            act(fetched);
            expect(screen.getByRole("tab", { name: "Far" })).toBeInTheDocument();
        });

        it("offers only Unicode emoji where custom ones can't be used", () => {
            setUpPacks();
            render(<EmojiPickerWithRecents onChoose={() => true} onFinished={vi.fn()} showCustomEmoji={false} />);
            expect(screen.queryByRole("tab", { name: "Server" })).not.toBeInTheDocument();
        });
    });
});
