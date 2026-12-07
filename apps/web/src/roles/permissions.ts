/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * The permissions a server's roles grant, and how each one is carried out on Matrix.
 *
 * They follow Discord's permissions, named and grouped as Discord groups them. Matrix has no roles: each room only has
 * power levels, one number per person, and one threshold per action. Aether turns the roles into those numbers (see
 * compilePowerLevels.ts), so for most permissions the homeserver itself refuses what the roles don't allow. Each
 * permission says where it is enforced, so the role editor can tell people honestly.
 */

import { _td } from "../languageHandler";

/** Every permission, by its name in role events. */
export const PERMISSIONS = [
    // General
    "view_channel",
    "manage_channels",
    "manage_roles",
    "manage_expressions",
    "manage_server",
    // Membership
    "create_invite",
    "manage_nicknames",
    "kick_members",
    "ban_members",
    "timeout_members",
    // Text
    "send_messages",
    "add_reactions",
    "attach_files",
    "mention_everyone",
    "manage_messages",
    "pin_messages",
    "send_polls",
    // Voice
    "connect",
    "mute_members",
    "move_members",
    "use_soundboard",
    // Advanced
    "administrator",
] as const;

/** A permission's name. */
export type Permission = (typeof PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

/** Whether a value names a permission this app knows. */
export function isPermission(value: unknown): value is Permission {
    return typeof value === "string" && PERMISSION_SET.has(value);
}

/** The groups the role editor lists permissions in. */
export type PermissionCategory = "general" | "membership" | "text" | "voice" | "advanced";

/**
 * Where a permission is enforced:
 * - `server`: the homeserver refuses the action, whatever app is used.
 * - `server_unencrypted`: the homeserver refuses it in unencrypted channels; in encrypted ones it cannot tell the
 *   action apart from a message, so only Aether apps hold back.
 * - `app`: only Aether apps hold back; other Matrix apps can still do it.
 */
export type Enforcement = "server" | "server_unencrypted" | "app";

/** How a permission is shown and carried out. */
export interface PermissionInfo {
    category: PermissionCategory;
    enforcement: Enforcement;
    title: TranslationKey;
    description: TranslationKey;
    /** Whether it is one of the powerful permissions to grant only to trusted people. */
    elevated?: boolean;
    /** Whether a channel can override it; server-wide permissions such as banning cannot. */
    channel: boolean;
    /**
     * Whether it is only set channel by channel. Everyone may view every channel unless a channel says otherwise, so
     * a role can't hide the whole server by accident.
     */
    channelOnly?: boolean;
}

/** Everything about each permission, in the order the role editor lists them. */
export const PERMISSION_INFO: Record<Permission, PermissionInfo> = {
    view_channel: {
        category: "general",
        enforcement: "server",
        title: _td("roles|permission|view_channel|title"),
        description: _td("roles|permission|view_channel|description"),
        channel: true,
        channelOnly: true,
    },
    manage_channels: {
        category: "general",
        enforcement: "server",
        title: _td("roles|permission|manage_channels|title"),
        description: _td("roles|permission|manage_channels|description"),
        elevated: true,
        channel: true,
    },
    manage_roles: {
        category: "general",
        enforcement: "server",
        title: _td("roles|permission|manage_roles|title"),
        description: _td("roles|permission|manage_roles|description"),
        elevated: true,
        channel: true,
    },
    manage_expressions: {
        category: "general",
        enforcement: "server",
        title: _td("roles|permission|manage_expressions|title"),
        description: _td("roles|permission|manage_expressions|description"),
        channel: true,
    },
    manage_server: {
        category: "general",
        enforcement: "server",
        title: _td("roles|permission|manage_server|title"),
        description: _td("roles|permission|manage_server|description"),
        elevated: true,
        channel: false,
    },
    create_invite: {
        category: "membership",
        enforcement: "server",
        title: _td("roles|permission|create_invite|title"),
        description: _td("roles|permission|create_invite|description"),
        channel: true,
    },
    manage_nicknames: {
        category: "membership",
        enforcement: "server",
        title: _td("roles|permission|manage_nicknames|title"),
        description: _td("roles|permission|manage_nicknames|description"),
        channel: false,
    },
    kick_members: {
        category: "membership",
        enforcement: "server",
        title: _td("roles|permission|kick_members|title"),
        description: _td("roles|permission|kick_members|description"),
        elevated: true,
        channel: false,
    },
    ban_members: {
        category: "membership",
        enforcement: "server",
        title: _td("roles|permission|ban_members|title"),
        description: _td("roles|permission|ban_members|description"),
        elevated: true,
        channel: false,
    },
    timeout_members: {
        category: "membership",
        enforcement: "server",
        title: _td("roles|permission|timeout_members|title"),
        description: _td("roles|permission|timeout_members|description"),
        elevated: true,
        channel: false,
    },
    send_messages: {
        category: "text",
        enforcement: "server",
        title: _td("roles|permission|send_messages|title"),
        description: _td("roles|permission|send_messages|description"),
        channel: true,
    },
    add_reactions: {
        category: "text",
        enforcement: "server_unencrypted",
        title: _td("roles|permission|add_reactions|title"),
        description: _td("roles|permission|add_reactions|description"),
        channel: true,
    },
    attach_files: {
        category: "text",
        enforcement: "app",
        title: _td("roles|permission|attach_files|title"),
        description: _td("roles|permission|attach_files|description"),
        channel: true,
    },
    mention_everyone: {
        category: "text",
        enforcement: "server",
        title: _td("roles|permission|mention_everyone|title"),
        description: _td("roles|permission|mention_everyone|description"),
        channel: true,
    },
    manage_messages: {
        category: "text",
        enforcement: "server",
        title: _td("roles|permission|manage_messages|title"),
        description: _td("roles|permission|manage_messages|description"),
        elevated: true,
        channel: true,
    },
    pin_messages: {
        category: "text",
        enforcement: "server",
        title: _td("roles|permission|pin_messages|title"),
        description: _td("roles|permission|pin_messages|description"),
        channel: true,
    },
    send_polls: {
        category: "text",
        enforcement: "server_unencrypted",
        title: _td("roles|permission|send_polls|title"),
        description: _td("roles|permission|send_polls|description"),
        channel: true,
    },
    connect: {
        category: "voice",
        enforcement: "server",
        title: _td("roles|permission|connect|title"),
        description: _td("roles|permission|connect|description"),
        channel: true,
    },
    mute_members: {
        category: "voice",
        enforcement: "server",
        title: _td("roles|permission|mute_members|title"),
        description: _td("roles|permission|mute_members|description"),
        channel: false,
    },
    move_members: {
        category: "voice",
        enforcement: "server",
        title: _td("roles|permission|move_members|title"),
        description: _td("roles|permission|move_members|description"),
        channel: true,
    },
    use_soundboard: {
        category: "voice",
        enforcement: "server_unencrypted",
        title: _td("roles|permission|use_soundboard|title"),
        description: _td("roles|permission|use_soundboard|description"),
        channel: true,
    },
    administrator: {
        category: "advanced",
        enforcement: "server",
        title: _td("roles|permission|administrator|title"),
        description: _td("roles|permission|administrator|description"),
        elevated: true,
        channel: false,
    },
};

/** The permission groups in the order they are listed, with their headings. */
export const PERMISSION_CATEGORIES: ReadonlyArray<{ id: PermissionCategory; title: TranslationKey }> = [
    { id: "general", title: _td("roles|category|general") },
    { id: "membership", title: _td("roles|category|membership") },
    { id: "text", title: _td("roles|category|text") },
    { id: "voice", title: _td("roles|category|voice") },
    { id: "advanced", title: _td("roles|category|advanced") },
];

/**
 * What every member of a new server may do, as in Discord: invite people, talk, react, share files and join voice.
 * Discord also lets everyone mention @everyone by default; Aether leaves that to roles, since in Matrix it notifies
 * every member of the channel on every device.
 */
export const DEFAULT_EVERYONE_PERMISSIONS: readonly Permission[] = [
    "create_invite",
    "send_messages",
    "add_reactions",
    "attach_files",
    "send_polls",
    "connect",
    "use_soundboard",
];

/** Every permission, for owners and administrators. */
export const ALL_PERMISSIONS: ReadonlySet<Permission> = new Set(PERMISSIONS);
