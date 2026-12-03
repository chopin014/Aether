/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { composeStories } from "@storybook/react-vite";
import { fn } from "storybook/test";

import * as stories from "./ActivityCard.stories";
import { ActivityCard } from "./ActivityCard";

const { RichPresence, DetectedGame, AskToJoin, Listening, OwnStreamWithMenu } = composeStories(stories);
const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);

describe("ActivityCard", () => {
    it("shows Rich Presence with its elapsed time and buttons", async () => {
        const onOpenLink = fn();
        render(<RichPresence onOpenLink={onOpenLink} />);
        expect(screen.getByRole("heading", { name: "Playing" })).toBeVisible();
        expect(screen.getByText("Subnautica 2 with Medal")).toBeVisible();
        expect(screen.getByText("Clipping Subnautica 2")).toBeVisible();
        expect(screen.getByText("26:57")).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Download Medal" }));
        expect(onOpenLink).toHaveBeenCalledWith("https://example.org/download");
    });

    it("shows where a detected game runs from", () => {
        render(<DetectedGame />);
        expect(screen.getByText("Proton")).toBeVisible();
        expect(screen.getByText("18:00")).toBeVisible();
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("shows the party size and asks to join", async () => {
        const onAskToJoin = fn();
        render(<AskToJoin onAskToJoin={onAskToJoin} />);
        expect(screen.getByText("In a party (3 of 5)")).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Ask to join" }));
        expect(onAskToJoin).toHaveBeenCalledWith("val");
    });

    it("shows a track's progress instead of a clock", () => {
        render(<Listening />);
        expect(screen.getByRole("heading", { name: "Listening to" })).toBeVisible();
        expect(screen.getByRole("progressbar", { name: "Progress" })).toHaveAttribute("aria-valuenow", "40");
        expect(screen.getByText("5:00")).toBeVisible();
    });

    it("opens the ⋯ menu", async () => {
        render(<OwnStreamWithMenu />);
        expect(screen.getByRole("heading", { name: "Streaming" })).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "More options" }));
        expect(await screen.findByRole("menuitem", { name: "Activity privacy" })).toBeVisible();
    });

    it("joins a voice channel and leaves out link buttons without a handler", async () => {
        const onJoin = fn();
        render(
            <ActivityCard
                now={NOW}
                activity={{
                    id: "v",
                    kind: "voice",
                    name: "General",
                    join: "join",
                    buttons: [{ label: "Site", url: "https://example.org" }],
                }}
                onJoin={onJoin}
            />,
        );
        await userEvent.click(screen.getByRole("button", { name: "Join voice" }));
        expect(onJoin).toHaveBeenCalledWith("v");
        expect(screen.getByRole("button", { name: "Site" })).toBeDisabled();
    });

    it("ticks the clock when not frozen", () => {
        vi.useFakeTimers({ now: NOW });
        try {
            render(<ActivityCard activity={{ id: "x", kind: "playing", name: "Game", startedAt: NOW - 5000 }} />);
            expect(screen.getByText("0:05")).toBeVisible();
            act(() => {
                vi.advanceTimersByTime(2000);
            });
        } finally {
            vi.useRealTimers();
        }
        expect(screen.getByText("0:07")).toBeVisible();
    });
});
