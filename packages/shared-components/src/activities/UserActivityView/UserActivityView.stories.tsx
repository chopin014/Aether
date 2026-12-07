/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { UserActivityView, type UserActivityViewActions, type UserActivityViewSnapshot } from "./UserActivityView";
import { useMockedViewModel } from "../../core/viewmodel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Props = UserActivityViewSnapshot & UserActivityViewActions & { variant: "popout" | "profile"; now?: number };

const UserActivityViewWrapperImpl = ({
    variant,
    now,
    join,
    askToJoin,
    askToStream,
    openLink,
    removeRecent,
    clearRecent,
    reportDetection,
    openPrivacySettings,
    ...snapshot
}: Props): JSX.Element => {
    const vm = useMockedViewModel(snapshot, {
        join,
        askToJoin,
        askToStream,
        openLink,
        removeRecent,
        clearRecent,
        reportDetection,
        openPrivacySettings,
    });
    return (
        <div style={{ width: 340 }}>
            <UserActivityView vm={vm} variant={variant} now={now} />
        </div>
    );
};
const UserActivityViewWrapper = withViewDocs(UserActivityViewWrapperImpl, UserActivityView);

const meta = {
    title: "Activities/UserActivityView",
    component: UserActivityViewWrapper,
    tags: ["autodocs"],
    args: {
        variant: "popout",
        now: NOW,
        isMe: false,
        activities: [
            {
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
        ],
        recent: [
            {
                id: "spotify",
                kind: "listening",
                name: "Mindless Bliss",
                detail: "Unlike Pluto",
                lastSeenAt: NOW - 7 * HOUR,
                badges: [{ kind: "tracks-this-week", count: 31 }],
            },
            {
                id: "valorant",
                kind: "playing",
                name: "VALORANT",
                lastSeenAt: NOW - DAY,
                badges: [{ kind: "returning", lastPlayedAt: NOW - 7 * 30 * DAY }],
            },
            {
                id: "cs2",
                kind: "playing",
                name: "Counter-Strike 2",
                platformLabel: "Steam",
                lastSeenAt: NOW - DAY - 3 * HOUR,
                badges: [{ kind: "streak", days: 4 }],
            },
            {
                id: "minecraft",
                kind: "playing",
                name: "Minecraft",
                lastSeenAt: NOW - 4 * DAY,
                badges: [{ kind: "new-player" }],
            },
        ],
        join: fn(),
        askToJoin: fn(),
        askToStream: fn(),
        openLink: fn(),
        removeRecent: fn(),
        clearRecent: fn(),
        reportDetection: fn(),
        openPrivacySettings: fn(),
    },
} satisfies Meta<typeof UserActivityViewWrapper>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** Someone's profile card: only what they are doing now. */
export const Popout: Story = {};

/** Someone in the same call as the viewer, who can be asked to stream their game. */
export const PopoutInCall: Story = {
    args: { activities: meta.args.activities.map((activity) => ({ ...activity, stream: "ask" as const })) },
};

/** Just after asking them to stream. */
export const PopoutAskedToStream: Story = {
    args: { activities: meta.args.activities.map((activity) => ({ ...activity, stream: "asked" as const })) },
};

/** The full profile's Activity tab: now, then recent activity with its badges. */
export const FullProfile: Story = { args: { variant: "profile" } };

/** Your own full profile, with who can see it and ways to clear history. */
export const OwnProfile: Story = {
    args: {
        variant: "profile",
        isMe: true,
        sharingSummary: "Visible to your friends and 3 Spaces",
        activities: [
            {
                id: "drg",
                kind: "playing",
                name: "Deep Rock Galactic",
                startedAt: NOW - 18 * MINUTE,
                platformLabel: "Proton",
            },
        ],
    },
};

/** Your own profile while sharing is paused. */
export const OwnProfilePaused: Story = { args: { ...OwnProfile.args, paused: true } };

const COLLECTION = [
    { id: "Q86919275", name: "VALORANT", playing: true },
    { id: "Q16972008", name: "Factorio" },
    { id: "Q1", name: "Hades" },
    { id: "Q2", name: "Counter-Strike 2" },
    { id: "Q3", name: "Minecraft" },
    { id: "Q4", name: "Subnautica 2" },
];

export const PopoutWithCollection: Story = { args: { collection: COLLECTION } };
