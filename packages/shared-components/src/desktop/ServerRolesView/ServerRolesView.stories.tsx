/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { useMockedViewModel } from "../../core/viewmodel";
import {
    ServerRolesView,
    type RoleEditorSnapshot,
    type RolePermissionGroup,
    type ServerRolesViewActions,
    type ServerRolesViewSnapshot,
} from "./ServerRolesView";

const actions: ServerRolesViewActions = {
    setQuery: fn(),
    setUpRoles: fn(),
    createRole: fn(),
    openRole: fn(),
    closeEditor: fn(),
    duplicateRole: fn(),
    deleteRole: fn(),
    reorderRoles: fn(),
    applyNow: fn(),
    viewAsRole: fn(),
    setTab: fn(),
    setName: fn(),
    setStyle: fn(),
    setColour: fn(),
    setGradient: fn(),
    setEmojiIcon: fn(),
    uploadIcon: fn(),
    setHoist: fn(),
    setMentionable: fn(),
    setPermissionQuery: fn(),
    togglePermission: fn(),
    clearPermissions: fn(),
    setMemberQuery: fn(),
    addMember: fn(),
    removeMember: fn(),
    save: fn(),
    reset: fn(),
};

function ServerRolesStory(snapshot: ServerRolesViewSnapshot): JSX.Element {
    const vm = useMockedViewModel(snapshot, actions);
    return (
        <div style={{ width: 960, maxWidth: "100%", padding: 24 }}>
            <ServerRolesView vm={vm} />
        </div>
    );
}

const roles: ServerRolesViewSnapshot["roles"] = [
    { id: "admin", name: "Admin", colours: { primary: "#e74c3c" }, memberCount: 2, editable: false, viewable: true },
    {
        id: "mod",
        name: "Moderator",
        colours: { primary: "#9e6bff", secondary: "#9fc1ff" },
        icon: { emoji: "🛡️" },
        memberCount: 5,
        editable: true,
        viewable: true,
    },
    {
        id: "vip",
        name: "VIP",
        colours: { primary: "#a9c9ff", secondary: "#ffbbec", tertiary: "#ffc3a0" },
        memberCount: 12,
        editable: true,
        viewable: true,
    },
    { id: "gamer", name: "Gamer", colours: { primary: "#2ecc71" }, memberCount: 40, editable: true, viewable: true },
    { id: "music", name: "Music", memberCount: 7, editable: true, viewable: true },
];

const permissionGroups: RolePermissionGroup[] = [
    {
        id: "general",
        title: "General server permissions",
        permissions: [
            {
                id: "manage_channels",
                title: "Manage Channels",
                description: "Allows members to create, edit, or delete channels.",
                enabled: true,
                enforcement: "server",
                elevated: true,
            },
            {
                id: "manage_roles",
                title: "Manage Roles",
                description: "Allows members to create roles lower than their highest role and give them to people.",
                enabled: false,
                enforcement: "server",
                elevated: true,
                lockedReason: "You need this permission yourself to grant it.",
            },
        ],
    },
    {
        id: "text",
        title: "Text channel permissions",
        permissions: [
            {
                id: "send_messages",
                title: "Send Messages",
                description: "Allows members to send messages in text channels.",
                enabled: true,
                enforcement: "server",
                elevated: false,
            },
            {
                id: "add_reactions",
                title: "Add Reactions",
                description: "Allows members to add new emoji reactions to a message.",
                enabled: true,
                enforcement: "server_unencrypted",
                elevated: false,
            },
            {
                id: "attach_files",
                title: "Attach Files",
                description: "Allows members to upload files or media in text channels.",
                enabled: false,
                enforcement: "app",
                elevated: false,
                unconfirmed: true,
            },
        ],
    },
];

const editor: RoleEditorSnapshot = {
    roleId: "mod",
    isEveryone: false,
    tab: "display",
    name: "Moderator",
    style: "gradient",
    colours: { primary: "#9e6bff", secondary: "#9fc1ff" },
    icon: { emoji: "🛡️" },
    hoist: true,
    mentionable: false,
    canUploadIcon: true,
    permissionQuery: "",
    permissionGroups,
    hasPermissions: true,
    members: [
        { userId: "@alice:example.org", name: "Alice", removable: true },
        { userId: "@bob:example.org", name: "Bob", removable: true },
    ],
    memberQuery: "",
    candidates: [],
    canManageMembers: true,
    viewable: true,
    dirty: false,
    saving: false,
    nag: 0,
};

const meta = {
    title: "Desktop/ServerRoles",
    component: ServerRolesStory,
    args: {
        canManage: true,
        canSetUp: false,
        setupSummary: [],
        query: "",
        roles,
        memberCount: 64,
        status: { outOfDate: 0, notes: [] },
        busy: false,
    },
} satisfies Meta<typeof ServerRolesStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const RoleList: Story = {};

export const SetUpFromPowerLevels: Story = {
    args: {
        roles: [],
        canSetUp: true,
        setupSummary: ["Moderator — 3 people, from power level 50", "Level 10 — 1 person"],
    },
};

export const OutOfDateWithNotes: Story = {
    args: {
        status: {
            outOfDate: 3,
            notes: ["Moderator also gets Pin Messages in #general, because Matrix gives permissions by rank."],
        },
    },
};

export const EditDisplay: Story = { args: { editor } };

export const EditSolidUnsaved: Story = {
    args: { editor: { ...editor, style: "solid", colours: { primary: "#3498db" }, dirty: true } },
};

export const EditHolographic: Story = {
    args: {
        editor: {
            ...editor,
            style: "holographic",
            colours: { primary: "#a9c9ff", secondary: "#ffbbec", tertiary: "#ffc3a0" },
        },
    },
};

export const EditPermissions: Story = { args: { editor: { ...editor, tab: "permissions" } } };

export const EditMembers: Story = {
    args: {
        editor: {
            ...editor,
            tab: "members",
            memberQuery: "car",
            candidates: [{ userId: "@carol:example.org", name: "Carol", removable: false }],
        },
    },
};

export const LockedRole: Story = {
    args: {
        editor: {
            ...editor,
            roleId: "admin",
            name: "Admin",
            style: "solid",
            colours: { primary: "#e74c3c" },
            lockedReason: "You can only edit roles below your highest role.",
            canManageMembers: false,
        },
    },
};

export const DefaultPermissions: Story = {
    args: {
        editor: {
            ...editor,
            roleId: "everyone",
            isEveryone: true,
            tab: "permissions",
            name: "@everyone",
            colours: undefined,
        },
    },
};
