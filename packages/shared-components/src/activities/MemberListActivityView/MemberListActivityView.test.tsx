/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { composeStories } from "@storybook/react-vite";
import { fn } from "storybook/test";

import * as stories from "./MemberListActivityView.stories";

const { Collapsed, Expanded, OnePerson, HiddenHere } = composeStories(stories);

describe("MemberListActivityView", () => {
    it("shows three groups while collapsed and counts people", async () => {
        const toggleCollapsed = fn();
        render(<Collapsed toggleCollapsed={toggleCollapsed} />);
        expect(screen.getByRole("heading", { name: "Activity — 11" })).toBeVisible();
        expect(screen.getAllByRole("listitem")).toHaveLength(3);
        expect(screen.getByText("5 people")).toBeVisible();
        expect(screen.getByText("+1")).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Activity — 11" }));
        expect(toggleCollapsed).toHaveBeenCalled();
    });

    it("shows every group when expanded", () => {
        render(<Expanded />);
        expect(screen.getAllByRole("listitem")).toHaveLength(5);
        expect(screen.getByRole("button", { name: "Activity — 11" })).toHaveAttribute("aria-expanded", "true");
    });

    it("opens a group into its people and their profiles", async () => {
        const openProfile = fn();
        render(<Collapsed openProfile={openProfile} />);
        const group = screen.getByRole("button", { name: /VALORANT/ });
        await userEvent.click(group);
        expect(group).toHaveAttribute("aria-expanded", "true");
        const list = group.closest("li")!;
        await userEvent.click(within(list as HTMLElement).getByRole("button", { name: /Bruno/ }));
        expect(openProfile).toHaveBeenCalledWith("@bruno:example.org");
    });

    it("shows one person's game with their clock", async () => {
        const openProfile = fn();
        render(<OnePerson openProfile={openProfile} />);
        expect(screen.getByText("2:00:00")).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Iris: Playing Minecraft" }));
        expect(openProfile).toHaveBeenCalledWith("@iris:example.org");
    });

    it("hides from the settings menu", async () => {
        const hideHere = fn();
        render(<Collapsed hideHere={hideHere} />);
        await userEvent.click(screen.getByRole("button", { name: "Activity settings" }));
        await userEvent.click(await screen.findByRole("menuitem", { name: "Hide in this Space" }));
        expect(hideHere).toHaveBeenCalled();
    });

    it("explains itself from the settings menu", async () => {
        render(<Collapsed />);
        await userEvent.click(screen.getByRole("button", { name: "Activity settings" }));
        await userEvent.click(await screen.findByRole("menuitem", { name: "About activity" }));
        expect(screen.getByText(/Nothing here is recorded or ranked/)).toBeVisible();
    });

    it("leaves a way back when hidden", async () => {
        const show = fn();
        render(<HiddenHere show={show} />);
        expect(screen.getByText("Activity hidden in this Space")).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Show" }));
        expect(show).toHaveBeenCalled();
    });

    it("renders nothing when nobody is doing anything", () => {
        const { container } = render(<Collapsed groups={[]} peopleCount={0} />);
        expect(container.querySelector("section")).toBeNull();
    });
});
