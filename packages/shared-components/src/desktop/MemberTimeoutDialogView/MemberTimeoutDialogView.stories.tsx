/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import {
    MemberTimeoutDialogView,
    type MemberTimeoutDialogViewActions,
    type MemberTimeoutDialogViewSnapshot,
} from "./MemberTimeoutDialogView";
import { useMockedViewModel } from "../../core/viewmodel";

const actions: MemberTimeoutDialogViewActions = {
    setDuration: fn(),
    setReason: fn(),
    submit: fn(),
    cancel: fn(),
};

function DialogStory(snapshot: MemberTimeoutDialogViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<MemberTimeoutDialogViewSnapshot, MemberTimeoutDialogViewActions>(snapshot, actions);
    return <MemberTimeoutDialogView vm={vm} />;
}

const meta = {
    title: "Desktop/MemberTimeoutDialog",
    component: DialogStory,
    args: {
        personName: "hLiTz",
        duration: "60s",
        reason: "",
        busy: false,
    },
} satisfies Meta<typeof DialogStory>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
/** A longer timeout with a reason. */
export const WithReason: Story = { args: { duration: "1d", reason: "Spamming #general" } };
export const Sending: Story = { args: { busy: true } };
export const Failed: Story = { args: { error: "You don't have permission to do that." } };
