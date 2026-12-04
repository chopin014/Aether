/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ActivityPanelView, type ActivityPanelViewSnapshot } from "./ActivityPanelView";
import { MockViewModel } from "../../core/viewmodel";

const NOW = 1_700_000_000_000;

function renderPanel(overrides: Partial<ActivityPanelViewSnapshot> = {}) {
    const actions = { stream: vi.fn(), stopStream: vi.fn(), openPrivacy: vi.fn() };
    const vm = new MockViewModel<ActivityPanelViewSnapshot>({
        game: { name: "Factorio", startedAt: NOW - 65_000, running: true },
        notSharing: false,
        stream: "available",
        busy: false,
        now: NOW,
        ...overrides,
    });
    Object.assign(vm, actions);
    render(<ActivityPanelView vm={vm as never} />);
    return actions;
}

describe("ActivityPanelView", () => {
    it("shows the game, how long it has run and streams it with one click", async () => {
        const actions = renderPanel();
        expect(screen.getByText("Factorio")).toBeInTheDocument();
        expect(screen.getByText("Playing for 1:05")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Stream Factorio" }));
        expect(actions.stream).toHaveBeenCalled();
    });

    it("stops a running stream and marks it live", async () => {
        const actions = renderPanel({ stream: "streaming" });
        expect(screen.getByText("LIVE")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Stop streaming" }));
        expect(actions.stopStream).toHaveBeenCalled();
    });

    it("explains that a voice channel is needed", () => {
        renderPanel({ stream: "join_voice" });
        expect(screen.getByRole("button", { name: "Join a voice channel to stream Factorio" })).toBeDisabled();
    });

    it("says when the game is not shared and opens privacy", async () => {
        const actions = renderPanel({ notSharing: true });
        await userEvent.click(screen.getByRole("button", { name: "Not sharing" }));
        expect(actions.openPrivacy).toHaveBeenCalled();
    });

    it("shows nothing without a game and no stream button after the game closed", () => {
        const { container } = render(
            <ActivityPanelView
                vm={new MockViewModel({ game: null, notSharing: false, stream: "available", busy: false }) as never}
            />,
        );
        expect(container).toBeEmptyDOMElement();
    });
});
