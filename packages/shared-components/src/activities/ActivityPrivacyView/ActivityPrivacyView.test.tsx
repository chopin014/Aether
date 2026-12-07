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

import * as stories from "./ActivityPrivacyView.stories";

const { Default, Paused, PreviewAsBigSpace, ApplyDefault } = composeStories(stories);

describe("ActivityPrivacyView", () => {
    it("turns sharing off and pauses it", async () => {
        const setSharing = fn();
        const pause = fn();
        render(<Default setSharing={setSharing} pause={pause} />);
        await userEvent.click(screen.getByRole("switch", { name: "Share my activity" }));
        expect(setSharing).toHaveBeenCalledWith(false);
        await userEvent.click(screen.getByRole("button", { name: "1 hour" }));
        expect(pause).toHaveBeenCalledWith("1h");
    });

    it("says when choices could not be saved to the account", () => {
        const { unmount } = render(<Default />);
        expect(screen.queryByRole("alert")).toBeNull();
        unmount();
        render(<Default saveFailed />);
        expect(screen.getByRole("alert").textContent).toContain("They already apply on this device");
    });

    it("shows a pause and resumes it", async () => {
        const resume = fn();
        render(<Paused resume={resume} />);
        expect(screen.getByRole("status")).toBeVisible();
        expect(screen.getByText(/Activity sharing is paused/)).toBeVisible();
        expect(screen.queryByRole("button", { name: "1 hour" })).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Resume now" }));
        expect(resume).toHaveBeenCalled();
    });

    it("chooses who sees it and which Spaces", async () => {
        const setAudience = fn();
        const setSpaceDefault = fn();
        const setSpaceShared = fn();
        render(<Default setAudience={setAudience} setSpaceDefault={setSpaceDefault} setSpaceShared={setSpaceShared} />);
        await userEvent.click(screen.getByRole("radio", { name: /Friends only/ }));
        expect(setAudience).toHaveBeenCalledWith("friends");
        await userEvent.click(screen.getByRole("radio", { name: "Share in all Spaces" }));
        expect(setSpaceDefault).toHaveBeenCalledWith("all");
        expect(screen.getByText("48210 members")).toBeVisible();
        await userEvent.click(screen.getByRole("switch", { name: "English" }));
        expect(setSpaceShared).toHaveBeenCalledWith("!english", true);
    });

    it("asks whether to apply a new default to joined Spaces", async () => {
        const applySpaceDefault = fn();
        render(<ApplyDefault applySpaceDefault={applySpaceDefault} />);
        expect(screen.getByRole("alert")).toBeVisible();
        expect(screen.getByText(/Space you're already in\?/)).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Only new Spaces" }));
        expect(applySpaceDefault).toHaveBeenCalledWith(false);
    });

    it("lists hidden people, kinds, joining and history", async () => {
        const unhidePerson = fn();
        const setKind = fn();
        const clearHistory = fn();
        render(<Default unhidePerson={unhidePerson} setKind={setKind} clearHistory={clearHistory} />);
        await userEvent.click(screen.getByRole("button", { name: "Show again" }));
        expect(unhidePerson).toHaveBeenCalledWith("@boss:example.org");
        expect(screen.getByRole("switch", { name: "Shows and videos" })).not.toBeChecked();
        await userEvent.click(screen.getByRole("switch", { name: "Music" }));
        expect(setKind).toHaveBeenCalledWith("listening", false);
        expect(screen.getByRole("switch", { name: "Let people ask to join" })).toBeChecked();
        await userEvent.click(screen.getByRole("button", { name: "Clear history" }));
        expect(clearHistory).toHaveBeenCalled();
    });

    it("previews what a viewer sees", async () => {
        const setPreviewViewer = fn();
        render(<Default setPreviewViewer={setPreviewViewer} />);
        expect(screen.getByText("Deep Rock Galactic")).toBeVisible();
        expect(screen.getByText("Example, since you're not doing anything right now:")).toBeVisible();
        await userEvent.click(screen.getByRole("radio", { name: "A member of Terra do boi gordo" }));
        expect(setPreviewViewer).toHaveBeenCalledWith("space", "!terra");
    });

    it("says when a viewer sees nothing", () => {
        render(<PreviewAsBigSpace />);
        expect(screen.getByText("Nothing. They can't see your activity.")).toBeVisible();
        expect(screen.getByRole("combobox", { name: "Space for the preview" })).toHaveValue("!english");
    });

    it("searches Spaces when there are many", async () => {
        const spaces = Array.from({ length: 9 }, (_, i) => ({
            id: `!s${i}`,
            name: i === 4 ? "Linux gaming" : `Space ${i}`,
            memberCount: 10,
            shared: true,
        }));
        render(<Default spaces={spaces} />);
        await userEvent.type(screen.getByPlaceholderText("Search Spaces"), "linux");
        expect(screen.getByRole("switch", { name: "Linux gaming" })).toBeVisible();
        expect(screen.queryByRole("switch", { name: "Space 1" })).toBeNull();
    });
});
