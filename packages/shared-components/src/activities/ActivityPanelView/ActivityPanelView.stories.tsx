/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { ActivityPanelView, type ActivityPanelViewActions, type ActivityPanelViewSnapshot } from "./ActivityPanelView";
import { useMockedViewModel } from "../../core/viewmodel";

const NOW = 1_700_000_000_000;

function PanelStory(snapshot: ActivityPanelViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<ActivityPanelViewSnapshot, ActivityPanelViewActions>(snapshot, {
        stream: fn(),
        stopStream: fn(),
        openPrivacy: fn(),
    });
    return (
        <div style={{ width: 320, background: "var(--cpd-color-bg-subtle-secondary)" }}>
            <ActivityPanelView vm={vm} />
        </div>
    );
}

const meta = {
    title: "Activities/Activity panel",
    component: PanelStory,
    args: {
        game: { name: "Factorio", startedAt: NOW - (42 * 60 + 7) * 1000, running: true },
        notSharing: false,
        stream: "available",
        busy: false,
        now: NOW,
    },
} satisfies Meta<typeof PanelStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CanStream: Story = {};
export const Streaming: Story = { args: { stream: "streaming" } };
export const JoinVoiceFirst: Story = { args: { stream: "join_voice" } };
export const NotSharing: Story = { args: { notSharing: true, stream: "hidden" } };
export const JustClosed: Story = { args: { game: { name: "Factorio", startedAt: NOW - 3_600_000, running: false } } };
