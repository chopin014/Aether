/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { composeStories } from "@storybook/react-vite";
import { fn } from "storybook/test";

import * as stories from "./RegisteredGamesView.stories";

const { Default, Wayland, WebOnly } = composeStories(stories);

describe("RegisteredGamesView", () => {
    it("lists games with their launcher and when they were played", () => {
        render(<Default />);
        expect(screen.getAllByText("Deep Rock Galactic")).toHaveLength(2);
        expect(screen.getAllByText("Playing now")).toHaveLength(2);
        expect(screen.getByText("Heroic")).toBeVisible();
        expect(screen.getByText("Last played 1d ago")).toBeVisible();
        expect(screen.getByText("Not in recent activity")).toBeVisible();
    });

    it("says when changes could not be saved to the account", () => {
        const { unmount } = render(<Default />);
        expect(screen.queryByRole("alert")).toBeNull();
        unmount();
        render(<Default saveFailed />);
        expect(screen.getByRole("alert").textContent).toContain("be saved to your account");
    });

    it("turns sharing off for one game", async () => {
        const setSharing = fn();
        render(<Default setSharing={setSharing} />);
        await userEvent.click(screen.getByRole("switch", { name: "Share activity from Counter-Strike 2" }));
        expect(setSharing).toHaveBeenCalledWith("steam:730", false);
    });

    it("filters and searches", async () => {
        render(<Default />);
        await userEvent.click(screen.getByRole("radio", { name: "Not shared" }));
        expect(screen.getByText("Fortnite")).toBeVisible();
        expect(screen.queryByText("osu!")).toBeNull();
        await userEvent.click(screen.getByRole("radio", { name: "All" }));
        await userEvent.type(screen.getByPlaceholderText("Search games"), "zzz");
        expect(screen.getByText("No games match.")).toBeVisible();
    });

    it("renames a game from its menu", async () => {
        const rename = fn();
        render(<Default rename={rename} />);
        await userEvent.click(screen.getByRole("button", { name: "More options for osu!" }));
        await userEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
        const input = screen.getByRole("textbox", { name: "Name for osu!" });
        await userEvent.clear(input);
        await userEvent.type(input, "osu! lazer{Enter}");
        expect(rename).toHaveBeenCalledWith("lutris:osu", "osu! lazer");
    });

    it("adds a program the detector missed", async () => {
        const addCandidate = fn();
        render(<Default addCandidate={addCandidate} />);
        await userEvent.click(screen.getByRole("button", { name: "Add it!" }));
        expect(screen.getByText("/home/me/Games/balatro/Balatro.exe")).toBeVisible();
        await userEvent.type(screen.getByRole("textbox", { name: "Name to show" }), "Balatro");
        await userEvent.click(screen.getByRole("button", { name: "Add game" }));
        expect(addCandidate).toHaveBeenCalledWith(4242, "Balatro");
    });

    it("explains Wayland and the browser", () => {
        const { unmount } = render(<Wayland />);
        expect(screen.getByText(/On Wayland/)).toBeVisible();
        expect(screen.getByText("No game detected")).toBeVisible();
        unmount();
        render(<WebOnly />);
        expect(screen.getByText(/detected by the Aether desktop app/)).toBeVisible();
        expect(screen.getByText(/No games yet/)).toBeVisible();
    });
});
