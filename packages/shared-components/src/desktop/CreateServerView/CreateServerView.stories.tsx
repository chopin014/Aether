/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import {
    CreateServerView,
    type CreateServerViewActions,
    type CreateServerViewSnapshot,
    type DiscordImportPreview,
} from "./CreateServerView";
import { useMockedViewModel } from "../../core/viewmodel";

function Flow(snapshot: CreateServerViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<CreateServerViewSnapshot, CreateServerViewActions>(snapshot, {
        startCreate: fn(),
        startJoin: fn(),
        chooseAudience: fn(),
        back: fn(),
        setName: fn(),
        setAvatar: fn(),
        create: fn(),
        setJoinAddress: fn(),
        join: fn(),
        explore: fn(),
        startImport: fn(),
        setImportLink: fn(),
        loadImport: fn(),
        setAudience: fn(),
        runImport: fn(),
        retryImport: fn(),
    });
    return (
        <div style={{ maxInlineSize: 440 }}>
            <CreateServerView vm={vm} />
        </div>
    );
}

const meta = {
    title: "Desktop/CreateServer",
    component: Flow,
    args: {
        step: "start",
        canChooseAudience: true,
        canExplore: true,
        audience: "friends",
        name: "Alice's server",
        joinAddress: "",
        importLink: "",
        busy: false,
    },
} satisfies Meta<typeof Flow>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Start: Story = {};
export const Audience: Story = { args: { step: "audience" } };
export const Customise: Story = { args: { step: "customise" } };
export const Creating: Story = { args: { step: "customise", busy: true, progress: "Setting up channels…" } };
export const Join: Story = { args: { step: "join", joinAddress: "https://matrix.to/#/#aether:matrix.org" } };

const preview: DiscordImportPreview = {
    categories: [
        {
            key: "top",
            channels: [
                { key: "1", name: "welcome", kind: "text", private: false, readOnly: true },
                {
                    key: "2",
                    name: "announcements",
                    kind: "text",
                    private: false,
                    readOnly: true,
                    convertedFrom: "Announcement",
                },
            ],
        },
        {
            key: "text",
            name: "Text Channels",
            channels: [
                { key: "3", name: "general", kind: "text", private: false, readOnly: false },
                { key: "4", name: "clips-and-highlights", kind: "text", private: false, readOnly: false },
                { key: "5", name: "help", kind: "text", private: false, readOnly: false, convertedFrom: "Forum" },
                { key: "6", name: "staff", kind: "text", private: true, readOnly: false },
            ],
        },
        {
            key: "voice",
            name: "Voice Channels",
            channels: [
                { key: "7", name: "Lounge", kind: "voice", private: false, readOnly: false },
                { key: "8", name: "Town hall", kind: "voice", private: false, readOnly: false, convertedFrom: "Stage" },
            ],
        },
    ],
    channelCount: 8,
    roleCount: 4,
    changes: [
        "1 announcement channel becomes a text channel where only moderators post.",
        "1 forum channel becomes a text channel.",
        "1 stage channel becomes a voice channel.",
        "1 private channel is invite only. Invite people to it yourself.",
    ],
    notImported: [
        "Server icon, banner, emoji and stickers: templates don't include them.",
        "Members, messages and events: templates only copy a server's layout.",
        "Slow mode on 2 channels.",
    ],
};

export const Import: Story = { args: { step: "import", importLink: "https://discord.new/hgM48av5Q69A" } };
export const ImportLoading: Story = {
    args: {
        step: "import",
        importLink: "https://discord.new/hgM48av5Q69A",
        busy: true,
        progress: "Loading the template…",
    },
};
export const ImportPreview: Story = {
    args: { step: "importPreview", name: "Gaming Hangout", audience: "community", importPreview: preview },
};
export const Importing: Story = {
    args: {
        step: "importing",
        busy: true,
        importDone: 3,
        importTotal: 8,
        progress: "Creating channel 4 of 8: help",
    },
};
export const ImportStopped: Story = {
    args: {
        step: "importing",
        importDone: 5,
        importTotal: 8,
        canRetryImport: true,
        error: "The import stopped before it finished. Check your connection and try again.",
    },
};
