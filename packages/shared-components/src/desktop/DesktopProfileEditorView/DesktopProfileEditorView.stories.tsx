/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import {
    DesktopProfileEditorView,
    type DesktopProfileEditorDraft,
    type DesktopProfileEditorViewActions,
    type DesktopProfileEditorViewSnapshot,
} from "./DesktopProfileEditorView";
import { useMockedViewModel } from "../../core/viewmodel";

/** Stand-in box art, so the story needs no network. */
const cover = (from: string, to: string): string =>
    `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><defs><linearGradient id="g" x2="0" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="2" height="3" fill="url(#g)"/></svg>`,
    )}`;

const DRAFT: DesktopProfileEditorDraft = {
    favouriteGame: {
        id: "Q1",
        name: "Heroes of Ancient Lands",
        coverUrl: cover("#6b4a1d", "#1d2a4a"),
        comment: "Hot-seat with my brother every Sunday.",
        tags: ["better_than_you", "obsessed"],
    },
    rotation: [{ id: "Q16972008", name: "Factorio", coverUrl: cover("#3b5d2a", "#141e10"), comment: "", tags: [] }],
    games: [{ id: "Q2", name: "Block Builders", coverUrl: cover("#3a7a3a", "#1b3a6a") }, { name: "Hades" }],
    wantToPlay: [{ id: "Q3", name: "Hollow Depths", coverUrl: cover("#3a2a5a", "#0a0a1a") }],
    displayName: "chopin",
    pronouns: "he/him",
    bio: "Building Aether.",
    statusEmoji: "🎹",
    statusText: "Nocturne in E-flat",
    theme: { primary: "#14163a", accent: "#7b2fd0" },
    decoration: "neon-ring",
    effect: "stars",
    nameplate: "moonlit",
    hasNameplateImage: false,
    nameStyle: { font: "pixel", effect: "neon", colour: "#ff7ab6", colourEnd: "#7b2fd0" },
    links: [{ id: "1", label: "Site", url: "https://example.org", invalid: false }],
    boardTitle: "Games I like",
    board: [{ id: "1", title: "Squad", caption: "brrr" }],
};

function EditorStory(snapshot: DesktopProfileEditorViewSnapshot): JSX.Element {
    // Applied locally so the story behaves like the real editor: pick something and watch the preview follow.
    const [draft, setDraft] = useState(snapshot.draft);
    const vm = useMockedViewModel<DesktopProfileEditorViewSnapshot, DesktopProfileEditorViewActions>(
        {
            ...snapshot,
            draft,
            preview: {
                ...snapshot.preview,
                displayName: draft.displayName,
                bio: draft.bio,
                pronouns: draft.pronouns,
                status: draft.statusText ? { emoji: draft.statusEmoji, text: draft.statusText } : undefined,
                appearance: {
                    theme: draft.theme,
                    decoration: draft.decoration,
                    effect: draft.effect,
                    nameplate: draft.nameplate ? { preset: draft.nameplate } : undefined,
                    nameStyle: draft.nameStyle,
                },
            },
        },
        {
            update: (patch) => setDraft((current) => ({ ...current, ...patch })),
            chooseAvatar: fn(),
            removeAvatar: fn(),
            chooseBanner: fn(),
            removeBanner: fn(),
            chooseNameplateImage: fn(),
            surpriseName: fn(),
            addLink: fn(),
            updateLink: fn(),
            removeLink: fn(),
            addBoardItem: fn(),
            updateBoardItem: fn(),
            removeBoardItem: fn(),
            searchGames: fn(),
            addGame: fn(),
            removeGame: fn(),
            setGameComment: fn(),
            toggleGameTag: fn(),
            save: fn(),
            reset: fn(),
        },
    );
    return <DesktopProfileEditorView vm={vm} />;
}

const meta = {
    title: "Desktop/Profile/Editor",
    component: EditorStory,
    args: {
        state: "ready",
        draft: DRAFT,
        preview: { userId: "@chopin:matrix.org", displayName: "chopin", presence: "online", roles: [] },
        hasBanner: false,
        hasAvatar: false,
        canSetDisplayName: true,
        canSetAvatar: true,
        tagOptions: [
            { spaceId: "!s:example.org", label: "ENG", emoji: "💗", colour: "#ff7ab6", spaceName: "English Server" },
        ],
        dirty: true,
        saving: false,
        saved: false,
        tooLarge: false,
        maxLinks: 6,
        maxBoardItems: 8,
        maxGames: 12,
        maxRotation: 4,
        maxWantToPlay: 12,
        gameResults: [],
    },
} satisfies Meta<typeof EditorStory>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Unsupported: Story = { args: { state: "unsupported" } };
export const ReadOnly: Story = { args: { state: "read_only" } };
export const SaveFailed: Story = { args: { error: "Your homeserver asked to slow down. Try again in a moment." } };
