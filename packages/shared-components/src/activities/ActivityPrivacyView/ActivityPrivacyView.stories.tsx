/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
    ActivityPrivacyView,
    type ActivityPrivacyViewActions,
    type ActivityPrivacyViewSnapshot,
} from "./ActivityPrivacyView";
import { useMockedViewModel } from "../../core/viewmodel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);

type Props = ActivityPrivacyViewSnapshot & ActivityPrivacyViewActions & { now?: number };

const Impl = ({
    now,
    setSharing,
    pause,
    resume,
    setAudience,
    setSpaceDefault,
    applySpaceDefault,
    setSpaceShared,
    unhidePerson,
    setKind,
    setShowDetails,
    setAllowAskToJoin,
    setFriendsJoinWithoutAsking,
    setKeepHistory,
    setHistoryAudience,
    clearHistory,
    setPreviewViewer,
    ...snapshot
}: Props): JSX.Element => {
    const vm = useMockedViewModel(snapshot, {
        setSharing,
        pause,
        resume,
        setAudience,
        setSpaceDefault,
        applySpaceDefault,
        setSpaceShared,
        unhidePerson,
        setKind,
        setShowDetails,
        setAllowAskToJoin,
        setFriendsJoinWithoutAsking,
        setKeepHistory,
        setHistoryAudience,
        clearHistory,
        setPreviewViewer,
    });
    return <ActivityPrivacyView vm={vm} now={now} />;
};
const Wrapper = withViewDocs(Impl, ActivityPrivacyView);

const meta = {
    title: "Activities/ActivityPrivacyView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        now: NOW,
        sharing: true,
        audience: "friends-and-spaces",
        spaceDefault: "small",
        smallSpaceLimit: 200,
        spaces: [
            { id: "!terra", name: "Terra do boi gordo", memberCount: 32, shared: true },
            { id: "!english", name: "English", memberCount: 48210, shared: false },
            { id: "!aether", name: "Aether", memberCount: 154, shared: true },
        ],
        hiddenPeople: [{ userId: "@boss:example.org", name: "My boss" }],
        kinds: { playing: true, listening: true, watching: false, streaming: true },
        showDetails: true,
        allowAskToJoin: true,
        friendsJoinWithoutAsking: false,
        keepHistory: true,
        historyAudience: "friends",
        preview: {
            viewer: "friend",
            spaceId: "!terra",
            example: true,
            activities: [
                {
                    id: "example",
                    kind: "playing",
                    name: "Deep Rock Galactic",
                    details: "Hazard 4 · Mining Expedition",
                    state: "In a group",
                    partySize: 2,
                    partyMax: 4,
                    startedAt: NOW - 23 * 60 * 1000,
                    platformLabel: "Proton",
                },
            ],
        },
        setSharing: fn(),
        pause: fn(),
        resume: fn(),
        setAudience: fn(),
        setSpaceDefault: fn(),
        applySpaceDefault: fn(),
        setSpaceShared: fn(),
        unhidePerson: fn(),
        setKind: fn(),
        setShowDetails: fn(),
        setAllowAskToJoin: fn(),
        setFriendsJoinWithoutAsking: fn(),
        setKeepHistory: fn(),
        setHistoryAudience: fn(),
        clearHistory: fn(),
        setPreviewViewer: fn(),
    },
} satisfies Meta<typeof Wrapper>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** The defaults: friends and small Spaces, with a preview as a friend sees it. */
export const Default: Story = {};

/** Paused for an hour. */
export const Paused: Story = { args: { pausedUntilLabel: "until 19:00" } };

/** The preview as a member of a big Space, who sees nothing. */
export const PreviewAsBigSpace: Story = {
    args: { preview: { viewer: "space", spaceId: "!english", example: true, activities: [] } },
};

/** Changing the default asks about the Spaces already joined. */
export const ApplyDefault: Story = {
    args: { spaceDefault: "all", pendingSpaceDefault: { value: "all", affected: 1 } },
};
