/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import {
    ChannelPermissionsView,
    type ChannelOverrideGroup,
    type ChannelPermissionsViewActions,
    type ChannelPermissionsViewSnapshot,
    type ChannelTargetItem,
} from "./ChannelPermissionsView";
import { useMockedViewModel } from "../../core/viewmodel";

const actions: ChannelPermissionsViewActions = {
    setPrivate: fn(),
    openPicker: fn(),
    closePicker: fn(),
    setPickerQuery: fn(),
    pick: fn(),
    removeAccess: fn(),
    selectOverride: fn(),
    removeOverride: fn(),
    setOverride: fn(),
    save: fn(),
    reset: fn(),
    applyNow: fn(),
};

const everyone: ChannelTargetItem = { key: "role:everyone", kind: "role", name: "@everyone", removable: false };
const staff: ChannelTargetItem = {
    key: "role:staff",
    kind: "role",
    name: "Staff",
    colours: { primary: "#f47fff", secondary: "#5865f2" },
    removable: true,
};
const raiders: ChannelTargetItem = {
    key: "role:raiders",
    kind: "role",
    name: "Raid Team",
    colours: { primary: "#e67e22" },
    removable: true,
};
const hlitz: ChannelTargetItem = {
    key: "member:@hlitz:example.org",
    kind: "member",
    name: "hLiTz",
    detail: "@hlitz:example.org",
    removable: true,
};

const groups: ChannelOverrideGroup[] = [
    {
        id: "general",
        title: "General",
        permissions: [
            {
                id: "view_channel",
                title: "View Channel",
                description: "Allows members to see this channel.",
                enforcement: "server",
                value: "deny",
            },
            {
                id: "manage_channels",
                title: "Manage Channel",
                description: "Allows members to change this channel's name and topic.",
                enforcement: "server",
                value: "inherit",
            },
        ],
    },
    {
        id: "text",
        title: "Text",
        permissions: [
            {
                id: "send_messages",
                title: "Send Messages",
                description: "Allows members to send messages in this channel.",
                enforcement: "server",
                value: "allow",
            },
            {
                id: "attach_files",
                title: "Attach Files",
                description: "Allows members to upload files.",
                enforcement: "app",
                value: "inherit",
                lockedReason: "You can only change permissions you have yourself.",
            },
        ],
    },
];

function PermissionsStory(snapshot: ChannelPermissionsViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<ChannelPermissionsViewSnapshot, ChannelPermissionsViewActions>(snapshot, actions);
    return (
        <div style={{ height: "760px", overflow: "auto", padding: "var(--cpd-space-6x)" }}>
            <ChannelPermissionsView vm={vm} />
        </div>
    );
}

const meta = {
    title: "Desktop/ChannelPermissions",
    component: PermissionsStory,
    args: {
        isPrivate: false,
        access: [],
        overrides: [everyone],
        selectedKey: everyone.key,
        groups,
        dirty: false,
        saving: false,
        nag: 0,
        status: { outOfDate: 0, notes: [] },
    },
} satisfies Meta<typeof PermissionsStory>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

export const Public: Story = {};
/** A private channel open to two roles and one member, with unsaved changes. */
export const Private: Story = {
    args: {
        isPrivate: true,
        access: [staff, raiders, hlitz],
        overrides: [everyone, staff, raiders, hlitz],
        selectedKey: staff.key,
        dirty: true,
    },
};
export const AddingAccess: Story = {
    args: {
        isPrivate: true,
        access: [staff],
        overrides: [everyone, staff],
        picker: {
            purpose: "access",
            query: "ra",
            results: [raiders, { ...hlitz, key: "member:@rae:example.org", name: "Rae", detail: "@rae:example.org" }],
        },
    },
};
export const Applying: Story = {
    args: {
        isPrivate: true,
        access: [staff],
        overrides: [everyone, staff],
        status: { outOfDate: 0, notes: [], progress: { done: 0, total: 1 } },
    },
};
export const Blocked: Story = {
    args: {
        isPrivate: true,
        access: [staff],
        overrides: [everyone, staff],
        status: {
            outOfDate: 0,
            notes: ["raids: 2 people who may no longer view this channel are still in it, and you can't remove them."],
        },
    },
};
export const Locked: Story = {
    args: { lockedReason: "You need Manage Roles in this channel to change its permissions." },
};
