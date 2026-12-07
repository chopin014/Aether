/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import {
    ServerDiscoverySettingsView,
    type ServerDiscoverySettingsViewActions,
    type ServerDiscoverySettingsViewSnapshot,
} from "./ServerDiscoverySettingsView";
import { useMockedViewModel } from "../../core/viewmodel";

function DiscoveryStory(snapshot: ServerDiscoverySettingsViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<ServerDiscoverySettingsViewSnapshot, ServerDiscoverySettingsViewActions>(snapshot, {
        createAddress: fn(),
        setListed: fn(),
        setHiddenFromCrawlers: fn(),
        askCrawler: fn(),
        editProfile: fn(),
        refresh: fn(),
    });
    return <ServerDiscoverySettingsView vm={vm} />;
}

const meta = {
    title: "Desktop/Server settings/Discovery",
    component: DiscoveryStory,
    args: {
        homeserver: "example.org",
        listing: "listed",
        canEdit: true,
        address: "#night-owls:example.org",
        hasIcon: true,
        hasDescription: true,
        isPublic: true,
        hiddenFromCrawlers: false,
        crawlRequest: "idle",
        crawlCoolingDown: false,
    },
} satisfies Meta<typeof DiscoveryStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Listed: Story = {};
export const NotListed: Story = {
    args: { listing: "not_listed", address: undefined, hasIcon: false, hasDescription: false },
};
export const RefusedOnMatrixOrg: Story = {
    args: {
        homeserver: "matrix.org",
        listing: "refused",
        directoryApplicationUrl: "https://matrix.org/homeserver/room-directory/",
    },
};
export const Checking: Story = { args: { listing: "checking" } };
export const Unknown: Story = { args: { listing: "unknown" } };
export const HiddenFromCrawlers: Story = { args: { hiddenFromCrawlers: true } };
export const CrawlerAsked: Story = { args: { crawlRequest: "sent", crawlCoolingDown: true } };
export const CrawlerFailed: Story = { args: { crawlRequest: "failed" } };
export const ReadOnly: Story = { args: { canEdit: false, listing: "not_listed", address: undefined } };
