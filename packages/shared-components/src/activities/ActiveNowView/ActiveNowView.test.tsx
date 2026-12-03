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

import * as stories from "./ActiveNowView.stories";

const { Default, Quiet } = composeStories(stories);

describe("ActiveNowView", () => {
    it("groups friends and offers to join their voice channel", async () => {
        const joinVoice = fn();
        render(<Default joinVoice={joinVoice} />);
        expect(screen.getByText("Ana and 2 others")).toBeVisible();
        expect(screen.getByText("Lounge")).toBeVisible();
        expect(screen.getByText("in Terra do boi gordo")).toBeVisible();
        expect(screen.getByText("34:00")).toBeVisible();
        expect(screen.getByText("Davi and 1 other")).toBeVisible();
        expect(screen.getByText("Listening to Spotify")).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Join voice" }));
        expect(joinVoice).toHaveBeenCalledWith("!lounge");
    });

    it("opens a profile and hides a friend from the menu", async () => {
        const openProfile = fn();
        const hidePerson = fn();
        render(<Default openProfile={openProfile} hidePerson={hidePerson} />);
        await userEvent.click(screen.getByRole("button", { name: /Fabio/ }));
        expect(openProfile).toHaveBeenCalledWith("@fabio:example.org");
        await userEvent.click(screen.getAllByRole("button", { name: "More options" })[2]);
        await userEvent.click(await screen.findByRole("menuitem", { name: "Hide Fabio from Active Now" }));
        expect(hidePerson).toHaveBeenCalledWith("@fabio:example.org");
    });

    it("says when it is quiet", () => {
        render(<Quiet />);
        expect(screen.getByText("It's quiet for now…")).toBeVisible();
    });
});
