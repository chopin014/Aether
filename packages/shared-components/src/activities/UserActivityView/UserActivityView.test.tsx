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

import * as stories from "./UserActivityView.stories";

const { Popout, PopoutInCall, PopoutAskedToStream, FullProfile, OwnProfile, OwnProfilePaused, PopoutWithCollection } =
    composeStories(stories);

describe("UserActivityView", () => {
    it("shows only current activity in the popout", async () => {
        const askToJoin = fn();
        render(<Popout askToJoin={askToJoin} />);
        expect(screen.getByText("VALORANT")).toBeVisible();
        expect(screen.queryByText("Recent activity")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Ask to join" }));
        expect(askToJoin).toHaveBeenCalledWith("val");
    });

    it("offers to ask someone in the same call to stream, once", async () => {
        const askToStream = fn();
        const { unmount } = render(<PopoutInCall askToStream={askToStream} />);
        await userEvent.click(screen.getByRole("button", { name: "Ask to stream" }));
        expect(askToStream).toHaveBeenCalledWith("val");
        unmount();

        render(<PopoutAskedToStream askToStream={askToStream} />);
        expect(screen.getByRole("button", { name: "Asked to stream" })).toBeDisabled();
    });

    it("does not offer to ask for a stream outside a call", () => {
        render(<Popout />);
        expect(screen.queryByRole("button", { name: "Ask to stream" })).toBeNull();
    });

    it("shows recent activity with Discord's badges on the full profile", () => {
        render(<FullProfile />);
        expect(screen.getByRole("heading", { name: "Recent activity" })).toBeVisible();
        expect(screen.getByText("31 tracks this week")).toBeVisible();
        expect(screen.getByText("Back after 7 months")).toBeVisible();
        expect(screen.getByText("4-day streak")).toBeVisible();
        expect(screen.getByText("New player")).toBeVisible();
        expect(screen.getByText("7h ago")).toBeVisible();
        expect(screen.getAllByText("1d ago")).toHaveLength(2);
        expect(screen.queryByRole("button", { name: "Clear history" })).toBeNull();
    });

    it("lets you clear and remove your own history and see who can see it", async () => {
        const clearRecent = fn();
        const removeRecent = fn();
        const openPrivacySettings = fn();
        render(
            <OwnProfile
                clearRecent={clearRecent}
                removeRecent={removeRecent}
                openPrivacySettings={openPrivacySettings}
            />,
        );
        await userEvent.click(screen.getByRole("button", { name: "Clear history" }));
        expect(clearRecent).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Visible to your friends and 3 Spaces" }));
        expect(openPrivacySettings).toHaveBeenCalled();
        await userEvent.click(screen.getAllByRole("button", { name: "More options" })[1]);
        await userEvent.click(await screen.findByRole("menuitem", { name: "Remove from recent activity" }));
        expect(removeRecent).toHaveBeenCalledWith("spotify");
    });

    it("says when your sharing is paused", () => {
        render(<OwnProfilePaused />);
        expect(screen.getByText("Sharing is paused. Only you can see this.")).toBeVisible();
    });

    it("renders nothing when there is nothing to show", () => {
        const { container } = render(<Popout activities={[]} />);
        expect(container.querySelector("[data-variant]")).toBeNull();
    });

    it("shows four games and +N in the popout, and leaves them to the board on the full profile", () => {
        const { unmount } = render(<PopoutWithCollection />);
        expect(screen.getByRole("heading", { name: "Game collection" })).toBeVisible();
        expect(screen.getByLabelText("2 more games")).toHaveTextContent("+2");
        expect(screen.getByTitle("VALORANT, playing now")).toBeVisible();
        expect(screen.getByTitle("Hades")).toBeVisible();
        expect(screen.queryByTitle("Minecraft")).toBeNull();
        unmount();
        render(<PopoutWithCollection variant="profile" activities={[]} />);
        expect(screen.queryByRole("heading", { name: "Game collection" })).toBeNull();
    });
});
