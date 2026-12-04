/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import {
    DiscoverPreviewView,
    type DiscoverPreviewViewActions,
    type DiscoverPreviewViewSnapshot,
} from "./DiscoverPreviewView";
import { useMockedViewModel } from "../../core/viewmodel";

function DiscoverPreviewStory(snapshot: DiscoverPreviewViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<DiscoverPreviewViewSnapshot, DiscoverPreviewViewActions>(snapshot, {
        join: fn(),
        lookAround: fn(),
        close: fn(),
        startReport: fn(),
        cancelReport: fn(),
        setReportReason: fn(),
        sendReport: fn(),
    });
    return (
        <div style={{ width: 480, padding: 24, background: "var(--cpd-color-bg-canvas-default)" }}>
            <DiscoverPreviewView vm={vm} />
        </div>
    );
}

const meta = {
    title: "Desktop/Discover preview",
    component: DiscoverPreviewStory,
    args: {
        entry: {
            roomId: "!games:example.org",
            name: "Video Games",
            memberCount: 3854,
            joined: false,
            origin: "games.example",
            language: "en",
        },
        isSpace: true,
        topic: "A space for all things video games: PC, console and mobile. Keep off-topic to the off-topic room.",
        channels: [
            { roomId: "!general", name: "general", kind: "text" },
            { roomId: "!pc", name: "pc-gaming", kind: "text" },
            { roomId: "!lounge", name: "Lounge", kind: "voice" },
            { roomId: "!indie", name: "Indie games", kind: "space" },
        ],
        moreChannels: 6,
        channelsStatus: "ready",
        canLookAround: true,
        askToJoin: false,
        report: "closed",
        reportReason: "",
    },
} satisfies Meta<typeof DiscoverPreviewStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Space: Story = {};
export const LoadingChannels: Story = { args: { channelsStatus: "loading", channels: [] } };
export const ChannelsAfterJoining: Story = { args: { channelsStatus: "unavailable", channels: [] } };
export const Room: Story = { args: { isSpace: false, channels: [], canLookAround: false, askToJoin: true } };
export const Reporting: Story = { args: { report: "editing", reportReason: "This community advertises scams." } };
export const Reported: Story = { args: { report: "sent" } };
