/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "@storybook/react-vite";

import {
    RegisteredGamesView,
    type RegisteredGameRow,
    type RegisteredGamesViewActions,
    type RegisteredGamesViewSnapshot,
} from "./RegisteredGamesView";
import { useMockedViewModel } from "../../core/viewmodel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

const NOW = Date.UTC(2026, 11, 3, 18, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const game = (
    id: string,
    name: string,
    platformLabel: string,
    extra: Partial<RegisteredGameRow> = {},
): RegisteredGameRow => ({
    id,
    name,
    detectedName: name,
    platformLabel,
    sharing: true,
    hideFromHistory: false,
    addedByUser: false,
    playing: false,
    ...extra,
});

const GAMES = [
    game("steam:548430", "Deep Rock Galactic", "Proton", { playing: true, lastPlayedAt: NOW }),
    game("steam:730", "Counter-Strike 2", "Steam", { lastPlayedAt: NOW - DAY }),
    game("heroic:fortnite", "Fortnite", "Heroic", { sharing: false, lastPlayedAt: NOW - 3 * DAY }),
    game("lutris:osu", "osu!", "Lutris", { lastPlayedAt: NOW - 9 * DAY, hideFromHistory: true }),
    game("celeste", "Celeste", "Native", { addedByUser: true, lastPlayedAt: NOW - 40 * DAY }),
];

type Props = RegisteredGamesViewSnapshot & RegisteredGamesViewActions & { now?: number };

const Impl = ({
    now,
    setSharing,
    rename,
    setHideFromHistory,
    remove,
    report,
    addCandidate,
    openPrivacySettings,
    ...snapshot
}: Props): JSX.Element => {
    const vm = useMockedViewModel(snapshot, {
        setSharing,
        rename,
        setHideFromHistory,
        remove,
        report,
        addCandidate,
        openPrivacySettings,
    });
    return <RegisteredGamesView vm={vm} now={now} />;
};
const Wrapper = withViewDocs(Impl, RegisteredGamesView);

const meta = {
    title: "Activities/RegisteredGamesView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        now: NOW,
        detection: true,
        wayland: false,
        current: GAMES[0],
        games: GAMES,
        candidates: [
            { pid: 4242, name: "Balatro.exe", exePath: "/home/me/Games/balatro/Balatro.exe", platformLabel: "Wine" },
        ],
        setSharing: fn(),
        rename: fn(),
        setHideFromHistory: fn(),
        remove: fn(),
        report: fn(),
        addCandidate: fn(),
        openPrivacySettings: fn(),
    },
} satisfies Meta<typeof Wrapper>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** Games from Steam, Proton, Heroic and Lutris with one playing now. */
export const Default: Story = {};

/** On Wayland, with nothing playing. */
export const Wayland: Story = { args: { wayland: true, current: undefined } };

/** In the browser, where games are not detected. */
export const WebOnly: Story = { args: { detection: false, current: undefined, games: [], candidates: [] } };
