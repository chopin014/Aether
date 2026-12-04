/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";

import { ProfileGamesView, type ProfileGameCard, type ProfileGamesViewSnapshot } from "./ProfileGamesView";
import { useMockedViewModel } from "../../core/viewmodel";

/** Stand-in box art: a gradient with the title, so stories need no network. */
function cover(title: string, from: string, to: string): string {
    return `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300"><defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="200" height="300" fill="url(#g)"/><circle cx="150" cy="70" r="46" fill="#fff" opacity="0.12"/><text x="16" y="270" font-family="sans-serif" font-weight="700" font-size="22" fill="#fff">${title}</text></svg>`,
    )}`;
}

function game(name: string, from: string, to: string, extra: Partial<ProfileGameCard> = {}): ProfileGameCard {
    return { key: name, name, coverUrl: cover(name, from, to), ...extra };
}

const FAVOURITE = game("Heroes of Ancient Lands", "#6b4a1d", "#1d2a4a", {
    comment: "Hot-seat with my brother every Sunday since 2004. Undefeated on the big map.",
    tags: ["better_than_you", "obsessed", "open_to_play"],
});

function GamesStory(snapshot: ProfileGamesViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<ProfileGamesViewSnapshot, object>(snapshot, {});
    return (
        <div style={{ width: 560, padding: 16, background: "var(--cpd-color-bg-canvas-default)" }}>
            <ProfileGamesView vm={vm} />
        </div>
    );
}

const meta = {
    title: "Activities/Profile games",
    component: GamesStory,
    args: {
        favourite: FAVOURITE,
        rotation: [
            game("Factory Planet", "#3b5d2a", "#141e10", {
                playing: true,
                comment: "Rebuilding the main bus. Again.",
                tags: ["expert", "looking_to_discuss"],
            }),
            game("Night Racer", "#5a1d5e", "#0c0d2a", { tags: ["casual", "kind_of_love_it"] }),
            game("Deep Mine", "#2b3b4f", "#0b0f14", { tags: ["looking_for_group"] }),
        ],
        liked: [
            game("Block Builders", "#3a7a3a", "#1b3a6a", { inCommon: true }),
            game("Monster Hunter Tales", "#4a4a4a", "#121212"),
            game("Neon City 2099", "#d6c21a", "#2a2a0a"),
            game("Gate of Heroes", "#2a3e6e", "#120a2a", { inCommon: true }),
            game("Sky Islands", "#6ab0d6", "#1a3a5a"),
        ],
        wantToPlay: [
            game("Hollow Depths", "#3a2a5a", "#0a0a1a"),
            {
                key: "no-art",
                name: "A Game Without Cover Art",
            },
        ],
    },
} satisfies Meta<typeof GamesStory>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Every widget filled in, with one game being played and two the viewer also likes. */
export const Default: Story = {};
/** Only a favourite game. */
export const FavouriteOnly: Story = { args: { rotation: [], liked: [], wantToPlay: [] } };
/** A long list collapses to two rows. */
export const LongList: Story = {
    args: {
        favourite: undefined,
        rotation: [],
        wantToPlay: [],
        liked: Array.from({ length: 12 }, (_, i) =>
            game(`Game ${i + 1}`, `hsl(${i * 30} 45% 40%)`, `hsl(${i * 30 + 60} 50% 12%)`),
        ),
    },
};
