/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { composeStories } from "@storybook/react-vite";
import userEvent from "@testing-library/user-event";
import { render, screen } from "@test-utils";
import { describe, expect, it } from "vitest";

import * as stories from "./StickerPickerView.stories";

const { Default, OnePack, NoResults } = composeStories(stories);

describe("StickerPickerView", () => {
    it("lists each pack's stickers under its name, with a rail to jump between packs", () => {
        render(<Default />);
        expect(screen.getByRole("region", { name: "Gaming Club" })).toBeInTheDocument();
        expect(screen.getByRole("region", { name: "Your stickers" })).toBeInTheDocument();
        expect(screen.getByRole("navigation", { name: "Sticker packs" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Your stickers" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: ":gg:" })).toHaveAttribute("title", ":gg:");
    });

    it("leaves out the rail when there is only one pack", () => {
        render(<OnePack />);
        expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    });

    it("sends the sticker clicked", async () => {
        render(<Default />);
        await userEvent.click(screen.getByRole("button", { name: ":wave:" }));
        expect(Default.args.sendSticker).toHaveBeenCalledWith("mine", "wave");
    });

    it("searches as the user types, starting focused", async () => {
        render(<Default />);
        const search = screen.getByRole("searchbox", { name: "Search stickers" });
        expect(search).toHaveFocus();
        await userEvent.keyboard("g");
        expect(Default.args.setQuery).toHaveBeenCalledWith("g");
    });

    it("says when nothing matches", () => {
        render(<NoResults />);
        expect(screen.getByText("No stickers match your search")).toBeInTheDocument();
    });
});
