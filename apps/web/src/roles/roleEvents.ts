/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * The events that carry a server's roles, and how they are read.
 *
 * A server (Space) keeps one state event per role and one per member who holds roles. Channels keep the role and
 * member overrides of their permissions in one state event each. Everything is read defensively: these events come
 * from any app, and a malformed one must never break the server.
 */

import { isPermission, type Permission } from "./permissions";

/** A role of a server: Space state, keyed by the role's ID. Empty content deletes the role. */
export const ROLE_EVENT_TYPE = "io.aether.role";

/**
 * That a member holds a role: Space state keyed by {@link roleMemberStateKey}, one event per role and member. Empty
 * content takes the role away.
 *
 * One event per pair, rather than one list per member, keeps who gave each role: the homeserver records the sender of
 * every state event, and Aether only honours a role given by someone allowed to give it (see ServerRoles.ts). A shared
 * list would carry the last editor's name for roles other people gave.
 */
export const ROLE_MEMBER_EVENT_TYPE = "io.aether.role.member";

/**
 * That a member is timed out: Space state keyed by their user ID, with `until`, the time it ends in milliseconds since
 * the epoch, and an optional `reason`. Content without a future `until` lifts it.
 */
export const TIMEOUT_EVENT_TYPE = "io.aether.member.timeout";

/** The longest timeout, as in Discord. */
export const MAX_TIMEOUT_MS = 28 * 24 * 60 * 60 * 1000;

/** The content of a timeout event. */
export interface TimeoutEventContent {
    v: number;
    until: number;
    reason?: string;
}

/** When a timeout event says the timeout ends, or undefined when it says nothing usable. */
export function readTimeoutUntil(content: unknown): number | undefined {
    const until = (content as Partial<TimeoutEventContent> | undefined)?.until;
    return typeof until === "number" && Number.isFinite(until) ? until : undefined;
}

/** A channel's permission overrides for roles and members: channel state with an empty state key. */
export const CHANNEL_PERMISSIONS_EVENT_TYPE = "io.aether.channel.permissions";

/** The ID of the role every member of a server has. It always exists, and only its permissions can change. */
export const EVERYONE_ROLE_ID = "everyone";

/** The most roles a server can have, as in Discord. */
export const MAX_ROLES = 250;

/** The longest role name, as in Discord. */
export const ROLE_NAME_MAX_LENGTH = 100;

/** The version of the role events Aether writes. Readers accept any version and ignore fields they don't know. */
export const ROLE_EVENTS_VERSION = 1;

/**
 * How a role colours its members' names: one colour, a gradient between two, or the holographic three-colour blend.
 */
export type RoleColourStyle = "solid" | "gradient" | "holographic";

/** A role's colours, as `#rrggbb`. */
export interface RoleColours {
    /** The colour of a solid role, and where a gradient starts. */
    primary: string;
    /** Where a gradient ends, or the middle of the holographic blend. */
    secondary?: string;
    /** The end of the holographic blend. */
    tertiary?: string;
}

/** The icon shown beside the names of a role's members: an uploaded image or an emoji. */
export type RoleIcon = { mxc: string } | { emoji: string };

/** The content of a {@link ROLE_EVENT_TYPE} event. Absent fields take their defaults. */
export interface RoleEventContent {
    v?: number;
    name?: string;
    /** Where the role sits in the server's order: higher ranks above lower. */
    position?: number;
    /** No colour when absent: members keep the default name colour. */
    colours?: RoleColours;
    icon?: RoleIcon;
    /** Whether the role's members are listed apart from the other online members. */
    hoist?: boolean;
    /** Whether anyone may @mention the role, not only people who may mention everyone. */
    mentionable?: boolean;
    /** The permissions the role grants, by name. Unknown names from newer apps are kept but not applied. */
    permissions?: string[];
}

/** One role's or member's override of some permissions in a channel. */
export interface PermissionOverwrite {
    /** Whether it applies to a role or to one member. */
    type: "role" | "member";
    /** The role ID or the member's user ID. */
    id: string;
    /** Permissions granted here even if the server's roles don't grant them. */
    allow: Permission[];
    /** Permissions taken away here even if the server's roles grant them. */
    deny: Permission[];
}

/** The content of a {@link CHANNEL_PERMISSIONS_EVENT_TYPE} event. */
export interface ChannelPermissionsEventContent {
    v?: number;
    overwrites?: Array<{ type?: string; id?: string; allow?: string[]; deny?: string[] }>;
}

/** A role, read from its event. */
export interface Role {
    id: string;
    name: string;
    position: number;
    colours?: RoleColours;
    icon?: RoleIcon;
    hoist: boolean;
    mentionable: boolean;
    permissions: Set<Permission>;
    /** Permission names this app doesn't know, kept so saving the role never drops them. */
    unknownPermissions: string[];
    /**
     * Permissions the role's event lists that do not count, because whoever last edited the role could not grant
     * them. Saving the role again, by someone who can, confirms them.
     */
    unconfirmed?: ReadonlySet<Permission>;
    /** Who last changed the role. */
    sender?: string;
}

/** The holographic blend, the same three colours for every role that uses it, as in Discord. */
export const HOLOGRAPHIC_COLOURS: Required<RoleColours> = {
    primary: "#a9c9ff",
    secondary: "#ffbbec",
    tertiary: "#ffc3a0",
};

/** The gradient a role starts with when someone switches it to a gradient. */
export const DEFAULT_GRADIENT: RoleColours = { primary: "#9e6bff", secondary: "#9fc1ff" };

/** The colour a role without one is shown in, where a colour is needed (a dot, a swatch). */
export const DEFAULT_ROLE_COLOUR = "#99aab5";

const HEX_COLOUR = /^#[0-9a-f]{6}$/;

/** A `#rrggbb` colour in lower case, or undefined when the value is not one. */
export function readColour(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const colour = value.trim().toLowerCase();
    return HEX_COLOUR.test(colour) ? colour : undefined;
}

/** The style a role's colours draw in. */
export function colourStyle(colours: RoleColours | undefined): RoleColourStyle {
    if (colours?.tertiary) return "holographic";
    if (colours?.secondary) return "gradient";
    return "solid";
}

function readColours(value: unknown): RoleColours | undefined {
    if (!value || typeof value !== "object") return undefined;
    const raw = value as Record<string, unknown>;
    const primary = readColour(raw.primary);
    if (!primary) return undefined;
    const secondary = readColour(raw.secondary);
    // A third colour only counts with a second one: the blend runs through all three.
    const tertiary = secondary ? readColour(raw.tertiary) : undefined;
    return { primary, ...(secondary ? { secondary } : {}), ...(tertiary ? { tertiary } : {}) };
}

function readIcon(value: unknown): RoleIcon | undefined {
    if (!value || typeof value !== "object") return undefined;
    const raw = value as Record<string, unknown>;
    // Only images on a homeserver: a web address would tell its owner who looks at the member list.
    if (typeof raw.mxc === "string" && raw.mxc.startsWith("mxc://")) return { mxc: raw.mxc };
    if (typeof raw.emoji === "string" && raw.emoji.trim() && raw.emoji.length <= 32) return { emoji: raw.emoji.trim() };
    return undefined;
}

/**
 * Read a role from its event, or undefined when the content is empty (a deleted role) or unusable. The everyone role
 * is read too, but only its permissions matter.
 */
export function readRole(id: string, content: unknown, sender?: string): Role | undefined {
    if (!id || !content || typeof content !== "object") return undefined;
    const raw = content as Record<string, unknown>;
    if (Object.keys(raw).length === 0) return undefined;
    const isEveryone = id === EVERYONE_ROLE_ID;
    const name = typeof raw.name === "string" ? raw.name.trim().slice(0, ROLE_NAME_MAX_LENGTH) : "";
    if (!name && !isEveryone) return undefined;
    const names = Array.isArray(raw.permissions) ? raw.permissions.filter((p) => typeof p === "string") : [];
    const permissions = new Set<Permission>();
    const unknownPermissions: string[] = [];
    for (const permission of names) {
        if (isPermission(permission)) permissions.add(permission);
        else if (!unknownPermissions.includes(permission)) unknownPermissions.push(permission);
    }
    return {
        id,
        name: isEveryone ? "@everyone" : name,
        position: isEveryone ? 0 : typeof raw.position === "number" && Number.isFinite(raw.position) ? raw.position : 0,
        colours: isEveryone ? undefined : readColours(raw.colours),
        icon: isEveryone ? undefined : readIcon(raw.icon),
        hoist: !isEveryone && raw.hoist === true,
        mentionable: !isEveryone && raw.mentionable === true,
        permissions,
        unknownPermissions,
        sender,
    };
}

/** The content to write for a role, keeping permission names this app doesn't know. */
export function roleContent(role: Omit<Role, "id" | "sender">): RoleEventContent {
    const content: RoleEventContent = {
        v: ROLE_EVENTS_VERSION,
        name: role.name,
        position: role.position,
        permissions: [...role.permissions, ...role.unknownPermissions],
    };
    if (role.colours) content.colours = role.colours;
    if (role.icon) content.icon = role.icon;
    if (role.hoist) content.hoist = true;
    if (role.mentionable) content.mentionable = true;
    return content;
}

/** Whether a {@link ROLE_MEMBER_EVENT_TYPE} event's content says the member holds the role. */
export function holdsRole(content: unknown): boolean {
    return !!content && typeof content === "object" && Object.keys(content).length > 0;
}

/**
 * The state key saying a member holds a role: the role's ID, then the user's ID. It must not start with the user's ID:
 * the homeserver only takes state keys starting with "@" from that very user.
 */
export function roleMemberStateKey(roleId: string, userId: string): string {
    return `${roleId}:${userId}`;
}

/** The role and user a member state key names, or undefined for a key in another form. */
export function parseRoleMemberStateKey(stateKey: string): { roleId: string; userId: string } | undefined {
    const split = stateKey.indexOf(":");
    if (split <= 0) return undefined;
    const roleId = stateKey.slice(0, split);
    const userId = stateKey.slice(split + 1);
    if (roleId === EVERYONE_ROLE_ID || !userId.startsWith("@") || !userId.includes(":")) return undefined;
    return { roleId, userId };
}

/** A channel's overrides, read from its event. Overrides naming nothing, or changing nothing, are dropped. */
export function readOverwrites(content: unknown): PermissionOverwrite[] {
    if (!content || typeof content !== "object") return [];
    const list = (content as ChannelPermissionsEventContent).overwrites;
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const overwrites: PermissionOverwrite[] = [];
    for (const raw of list) {
        if (!raw || typeof raw !== "object") continue;
        const type = raw.type === "member" ? "member" : raw.type === "role" ? "role" : undefined;
        if (!type || typeof raw.id !== "string" || !raw.id) continue;
        const key = `${type}:${raw.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const allow = (Array.isArray(raw.allow) ? raw.allow : []).filter(isPermission);
        // A permission both allowed and denied counts as allowed, as the last write of a tri-state switch does.
        const deny = (Array.isArray(raw.deny) ? raw.deny : []).filter((p) => isPermission(p) && !allow.includes(p));
        if (allow.length === 0 && deny.length === 0) continue;
        overwrites.push({ type, id: raw.id, allow: [...new Set(allow)], deny: [...new Set(deny)] as Permission[] });
    }
    return overwrites;
}

/**
 * Sort roles from the highest to the lowest, as Discord does: higher position first, then by ID so every app agrees
 * on ties, and the everyone role always last.
 */
export function compareRoles(a: Role, b: Role): number {
    if (a.id === EVERYONE_ROLE_ID) return b.id === EVERYONE_ROLE_ID ? 0 : 1;
    if (b.id === EVERYONE_ROLE_ID) return -1;
    if (a.position !== b.position) return b.position - a.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A new random role ID: 16 letters and digits that never collide with a user ID or the everyone role. */
export function newRoleId(): string {
    const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
}
