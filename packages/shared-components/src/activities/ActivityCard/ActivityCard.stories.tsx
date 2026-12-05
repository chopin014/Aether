/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { ActivityCard } from "./ActivityCard";

const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);
const MINUTE = 60 * 1000;

const meta = {
    title: "Activities/ActivityCard",
    component: ActivityCard,
    tags: ["autodocs"],
    decorators: [
        (Story) => (
            <div style={{ width: 320 }}>
                <Story />
            </div>
        ),
    ],
    args: {
        now: NOW,
        onJoin: fn(),
        onAskToJoin: fn(),
        onOpenLink: fn(),
        activity: {
            id: "rp",
            kind: "playing",
            name: "Subnautica 2 with Medal",
            details: "Clipping Subnautica 2",
            state: "with Medal",
            startedAt: NOW - 26 * MINUTE - 57 * 1000,
            buttons: [
                { label: "Follow on Medal", url: "https://example.org/follow" },
                { label: "Download Medal", url: "https://example.org/download" },
            ],
        },
    },
} satisfies Meta<typeof ActivityCard>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** Rich Presence with two link buttons, like the "Playing" card in Discord's profile popout. */
export const RichPresence: Story = {};

/** A game found by detection under Proton: just the name, the clock and where it runs. */
export const DetectedGame: Story = {
    args: {
        activity: {
            id: "drg",
            kind: "playing",
            name: "Deep Rock Galactic",
            startedAt: NOW - 18 * MINUTE,
            platformLabel: "Proton",
        },
    },
};

/** A party the viewer may ask to join. */
export const AskToJoin: Story = {
    args: {
        activity: {
            id: "val",
            kind: "playing",
            name: "VALORANT",
            details: "Competitive · Ascent",
            state: "In a party",
            partySize: 3,
            partyMax: 5,
            startedAt: NOW - 42 * MINUTE,
            join: "ask",
        },
    },
};

/** Music with a known length shows how far through the track it is. */
export const Listening: Story = {
    args: {
        activity: {
            id: "spotify",
            kind: "listening",
            name: "Spotify",
            details: "Mindless Bliss",
            state: "Unlike Pluto",
            startedAt: NOW - 2 * MINUTE,
            endsAt: NOW + 3 * MINUTE,
        },
    },
};

/** A stream, with the viewer's own ⋯ menu. */
export const OwnStreamWithMenu: Story = {
    args: {
        activity: {
            id: "stream",
            kind: "streaming",
            name: "Hollow Knight",
            details: "Steel Soul run",
            startedAt: NOW - 25 * MINUTE,
        },
        menu: [
            { id: "privacy", label: "Activity privacy", onSelect: fn() },
            { id: "report", label: "Report wrong game", onSelect: fn() },
        ],
    },
};
