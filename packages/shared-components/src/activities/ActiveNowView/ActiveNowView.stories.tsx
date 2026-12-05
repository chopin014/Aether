/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { ActiveNowView, type ActiveNowViewActions, type ActiveNowViewSnapshot } from "./ActiveNowView";
import { useMockedViewModel } from "../../core/viewmodel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);
const MINUTE = 60 * 1000;
const person = (name: string): { userId: string; name: string } => ({
    userId: `@${name.toLowerCase()}:example.org`,
    name,
});

type Props = ActiveNowViewSnapshot & ActiveNowViewActions & { now?: number };

const Impl = ({ now, openProfile, openConversation, joinVoice, hidePerson, ...snapshot }: Props): JSX.Element => {
    const vm = useMockedViewModel(snapshot, { openProfile, openConversation, joinVoice, hidePerson });
    return (
        <div style={{ width: 340 }}>
            <ActiveNowView vm={vm} now={now} />
        </div>
    );
};
const Wrapper = withViewDocs(Impl, ActiveNowView);

const meta = {
    title: "Activities/ActiveNowView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        now: NOW,
        cards: [
            {
                id: "voice:!lounge",
                people: [person("Ana"), person("Bruno"), person("Carla")],
                voice: { roomId: "!lounge", channelName: "Lounge", spaceName: "Terra do boi gordo", count: 5 },
                activity: { kind: "playing", name: "Deep Rock Galactic", startedAt: NOW - 34 * MINUTE },
            },
            {
                id: "activity:valorant",
                people: [person("Davi"), person("Elis")],
                activity: {
                    kind: "playing",
                    name: "VALORANT",
                    details: "Competitive · Ascent",
                    startedAt: NOW - 12 * MINUTE,
                },
            },
            {
                id: "activity:spotify",
                people: [person("Fabio")],
                activity: { kind: "listening", name: "Spotify", details: "Mindless Bliss — Unlike Pluto" },
            },
        ],
        openProfile: fn(),
        openConversation: fn(),
        joinVoice: fn(),
        hidePerson: fn(),
    },
} satisfies Meta<typeof Wrapper>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** Friends in voice, in a game together, and listening. */
export const Default: Story = {};

/** Nobody is doing anything. */
export const Quiet: Story = { args: { cards: [] } };
