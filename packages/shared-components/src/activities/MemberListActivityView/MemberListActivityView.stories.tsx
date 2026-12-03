/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
    MemberListActivityView,
    type ActivityGroupData,
    type MemberListActivityViewActions,
    type MemberListActivityViewSnapshot,
} from "./MemberListActivityView";
import { useMockedViewModel } from "../../core/viewmodel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);
const MINUTE = 60 * 1000;

const person = (name: string, minutes: number): ActivityGroupData["people"][number] => ({
    userId: `@${name.toLowerCase()}:example.org`,
    name,
    startedAt: NOW - minutes * MINUTE,
});

const GROUPS: ActivityGroupData[] = [
    {
        id: "valorant",
        kind: "playing",
        name: "VALORANT",
        people: [person("Ana", 52), person("Bruno", 40), person("Carla", 33), person("Davi", 20), person("Elis", 5)],
    },
    { id: "cs2", kind: "playing", name: "Counter-Strike 2", people: [person("Fabio", 64), person("Gil", 12)] },
    { id: "spotify", kind: "listening", name: "Spotify", people: [person("Heloisa", 9)] },
    { id: "minecraft", kind: "playing", name: "Minecraft", people: [person("Iris", 120)] },
    { id: "stream", kind: "streaming", name: "Hollow Knight", people: [person("Joana", 25)] },
];

type Props = MemberListActivityViewSnapshot & MemberListActivityViewActions & { now?: number };

const Impl = ({
    now,
    toggleCollapsed,
    openProfile,
    hideHere,
    hideEverywhere,
    show,
    openPrivacySettings,
    ...snapshot
}: Props): JSX.Element => {
    const vm = useMockedViewModel(snapshot, {
        toggleCollapsed,
        openProfile,
        hideHere,
        hideEverywhere,
        show,
        openPrivacySettings,
    });
    return (
        <div style={{ width: 240 }}>
            <MemberListActivityView vm={vm} now={now} />
        </div>
    );
};
const Wrapper = withViewDocs(Impl, MemberListActivityView);

const meta = {
    title: "Activities/MemberListActivityView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        now: NOW,
        groups: GROUPS,
        peopleCount: 11,
        collapsed: true,
        hidden: false,
        toggleCollapsed: fn(),
        openProfile: fn(),
        hideHere: fn(),
        hideEverywhere: fn(),
        show: fn(),
        openPrivacySettings: fn(),
    },
} satisfies Meta<typeof Wrapper>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** A busy Space: three groups while collapsed, however many people there are. */
export const Collapsed: Story = {};

/** Expanded to every group. */
export const Expanded: Story = { args: { collapsed: false } };

/** A small server with one person playing, like the owner's "Atividade — 1". */
export const OnePerson: Story = { args: { groups: [GROUPS[3]], peopleCount: 1 } };

/** Hidden by the viewer in this Space. */
export const HiddenHere: Story = { args: { hidden: "here" } };
