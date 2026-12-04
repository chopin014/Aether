/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * Turning a server's roles into each room's power levels, so the homeserver enforces them.
 *
 * Matrix gives each person one number per room and each action one threshold: someone may act when their number
 * reaches the action's threshold. Roles are richer: two roles can grant different things with neither containing the
 * other. So, room by room:
 *
 * 1. Work out what every member with roles may do there, as Discord would (server roles, then channel overrides), and
 *    keep the actions Matrix can enforce.
 * 2. Group people who may do exactly the same actions into profiles. Most servers have a handful.
 * 3. Line the profiles up, each above the ones whose actions it includes, ties broken by role rank, and give them
 *    rising numbers. Profiles missing something everyone may do (a "Muted" role) go below everyone, at negative numbers.
 * 4. Set each action's threshold to the number of the lowest profile allowed it.
 *
 * Where roles don't form such a line, a profile above another gets that one's actions too. Each of these extra grants
 * (and the actions a restricted profile loses) is reported, so the role editor can say so plainly.
 */

import { type Permission } from "./permissions";
import { ANY_MEMBER, type ServerRoles } from "./ServerRoles";
import {
    CHANNEL_PERMISSIONS_EVENT_TYPE,
    type PermissionOverwrite,
    ROLE_EVENT_TYPE,
    ROLE_MEMBER_EVENT_TYPE,
    TIMEOUT_EVENT_TYPE,
} from "./roleEvents";

/** What a room is, which decides the actions its roles govern. */
export type RoomKind = "server" | "text" | "voice";

/** The power-level content keys Aether reads and writes. Other keys are kept as they are. */
export interface PowerLevelsContent {
    users?: Record<string, number>;
    users_default?: number;
    events?: Record<string, number>;
    events_default?: number;
    state_default?: number;
    ban?: number;
    kick?: number;
    redact?: number;
    invite?: number;
    notifications?: Record<string, number>;
    [key: string]: unknown;
}

/**
 * The level of a server's owners, which Matrix apps label "Admin". The roles never give it, so owners can always
 * demote anyone the roles made an administrator: Matrix only lets people change the levels of those below them.
 */
export const OWNER_LEVEL = 100;

/** The level of administrators the roles made: just below the owners. */
export const ADMIN_LEVEL = 99;

/** The lowest level of a profile with moderation actions, which other Matrix apps label "Moderator". */
const MODERATOR_LEVEL = 50;

/** A threshold the power levels hold: a top-level key, the notification key, or an event type. */
export type Threshold = { key: "kick" | "ban" | "invite" | "redact" } | { notification: "room" } | { event: string };

/** One action Matrix enforces, and the permission that governs it. */
export interface Capability {
    id: string;
    permission: Permission;
    threshold: Threshold;
    /** Whether it is a moderation action: profiles with one take levels other apps label "Moderator". */
    moderation?: boolean;
}

const top = (key: "kick" | "ban" | "invite" | "redact", permission: Permission, moderation?: boolean): Capability => ({
    id: key,
    permission,
    threshold: { key },
    moderation,
});
const event = (type: string, permission: Permission, moderation?: boolean): Capability => ({
    id: `event:${type}`,
    permission,
    threshold: { event: type },
    moderation,
});

/** The server's details, changed with Manage Server. */
const SERVER_DETAILS = [
    "m.room.name",
    "m.room.avatar",
    "m.room.topic",
    "m.room.canonical_alias",
    "m.room.join_rules",
    "m.room.history_visibility",
    "m.room.guest_access",
    "io.aether.space.tag",
];

/** The server's channel list and categories, changed with Manage Channels. */
const SERVER_LAYOUT = [
    "m.space.child",
    "io.aether.space.category",
    "io.aether.space.channel",
    "io.aether.space.category.deleted",
];

/** The actions roles govern in the server room itself. */
const SERVER_CAPABILITIES: Capability[] = [
    top("invite", "create_invite"),
    top("kick", "kick_members", true),
    top("ban", "ban_members", true),
    ...SERVER_DETAILS.map((type) => event(type, "manage_server")),
    ...SERVER_LAYOUT.map((type) => event(type, "manage_channels")),
    event(ROLE_EVENT_TYPE, "manage_roles", true),
    event(ROLE_MEMBER_EVENT_TYPE, "manage_roles", true),
    event("m.room.power_levels", "manage_roles", true),
    event(TIMEOUT_EVENT_TYPE, "timeout_members", true),
    event("io.aether.member.nick", "manage_nicknames"),
    event("io.aether.voice.server_mute", "mute_members"),
    event("io.aether.soundboard.sound", "manage_expressions"),
];

/** Message-like events, which encrypted channels send as `m.room.encrypted`. */
const MESSAGE_EVENTS = ["m.room.message", "m.sticker"];

/** The governed event types that are not state, whose threshold defaults to `events_default`. */
const TIMELINE_EVENTS = new Set([
    ...MESSAGE_EVENTS,
    "m.room.encrypted",
    "m.reaction",
    "m.poll.start",
    "org.matrix.msc3381.poll.start",
    "io.aether.soundboard.play",
]);

/**
 * The actions roles govern in every channel. In a private channel an invite lets someone in who may not otherwise
 * join, so only people who may change who sees it can send one: Create Invite is for inviting people to the server.
 */
function channelCapabilities(kind: "text" | "voice", encrypted: boolean, isPrivate: boolean): Capability[] {
    const capabilities: Capability[] = [
        top("invite", isPrivate ? "manage_roles" : "create_invite"),
        top("kick", "kick_members", true),
        top("ban", "ban_members", true),
        top("redact", "manage_messages", true),
        { id: "notification:room", permission: "mention_everyone", threshold: { notification: "room" } },
        ...MESSAGE_EVENTS.map((type) => event(type, "send_messages")),
        // In an encrypted channel every message, reaction and poll is an `m.room.encrypted` event, so sending is all
        // the homeserver can tell apart. Reactions and polls are then left to Aether apps.
        event("m.room.encrypted", "send_messages"),
        event("m.reaction", "add_reactions"),
        event("org.matrix.msc3381.poll.start", "send_polls"),
        event("m.poll.start", "send_polls"),
        event("m.room.pinned_events", "pin_messages"),
        event("m.room.name", "manage_channels"),
        event("m.room.topic", "manage_channels"),
        event("m.room.avatar", "manage_channels"),
        event("m.room.history_visibility", "manage_channels"),
        event("m.room.join_rules", "manage_roles", true),
        event("m.room.power_levels", "manage_roles", true),
        event(CHANNEL_PERMISSIONS_EVENT_TYPE, "manage_roles", true),
    ];
    if (kind === "voice") {
        capabilities.push(
            event("org.matrix.msc3401.call.member", "connect"),
            event("io.aether.call.voice_state", "connect"),
            event("io.aether.voice.move", "move_members"),
            event("io.aether.soundboard.sound", "manage_expressions"),
        );
        // Soundboard plays are timeline events: encrypted in an encrypted channel, so then only Aether apps hold back.
        if (!encrypted) capabilities.push(event("io.aether.soundboard.play", "use_soundboard"));
    }
    return capabilities;
}

/** The actions roles govern in a room of this kind. */
export function capabilitiesFor(kind: RoomKind, encrypted: boolean, isPrivate = false): Capability[] {
    return kind === "server" ? SERVER_CAPABILITIES : channelCapabilities(kind, encrypted, isPrivate);
}

/** A permission someone gets in a room only because of where their profile sits, or loses for the same reason. */
export interface GrantReport {
    permission: Permission;
    userIds: string[];
}

/** A change the person applying the roles could not make, because Matrix needs more power than they have. */
export interface BlockedChange {
    /** A user whose level could not change, or a threshold (`kick`, `event:m.room.name`…). */
    target: string;
    from?: number;
    to?: number;
}

/** What compiling one room gives. */
export interface CompiledRoom {
    content: PowerLevelsContent;
    /** Whether the content differs from the room's current power levels. */
    changed: boolean;
    overGrants: GrantReport[];
    underGrants: GrantReport[];
    blocked: BlockedChange[];
}

/** What compiling one room needs. */
export interface CompileRoomInput {
    kind: RoomKind;
    encrypted: boolean;
    roles: ServerRoles;
    /** The channel's overrides; none for the server room. */
    overwrites: readonly PermissionOverwrite[];
    /** The room's current power levels. */
    current: PowerLevelsContent;
    /** The room's creators in room versions where they outrank everyone and are kept out of `users`. */
    creators: ReadonlySet<string>;
    /** Who applies the roles, and their level in this room (Infinity for a creator). */
    actor: { userId: string; level: number };
    /** The time to compile for, in milliseconds since the epoch: it decides whose timeouts still last. */
    now: number;
}

interface Profile {
    capabilities: Set<string>;
    users: string[];
    /** The rank of the highest role among its users: a larger number is higher. */
    rank: number;
    level: number;
}

/**
 * Compile one room's power levels from the server's roles. Pure: it reads nothing but its input, so every app
 * compiling the same roles writes the same levels, and an unchanged room is left alone.
 */
export function compileRoom(input: CompileRoomInput): CompiledRoom {
    const { roles, kind, overwrites, current, creators, actor, now } = input;
    const capabilities = capabilitiesFor(
        kind,
        input.encrypted,
        kind !== "server" && roles.isPrivateChannel(overwrites),
    );
    // A timed-out member may do nothing, so they sit below everyone: the homeserver then refuses whatever they send.
    const permissionsOf = (userId: string): Set<Permission> => {
        if (roles.timedOutUntil(userId, now) !== undefined) return new Set();
        return kind === "server" ? roles.serverPermissions(userId) : roles.channelPermissions(userId, overwrites);
    };
    const capabilitiesOf = (permissions: Set<Permission>): Set<string> =>
        new Set(capabilities.filter((c) => permissions.has(c.permission)).map((c) => c.id));

    // Everyone the roles say something about in this room, and everyone the room's levels name today.
    const people = new Set<string>([
        ...roles.membersWithRoles,
        ...roles.timedOutMembers(now),
        ...roles.owners,
        ...Object.keys(current.users ?? {}),
        ...overwrites.filter((o) => o.type === "member").map((o) => o.id),
    ]);
    for (const creator of creators) people.delete(creator);

    const levels = new Map<string, number>();
    const everyone = capabilitiesOf(permissionsOf(ANY_MEMBER));
    const above = new Map<string, Profile>();
    const below = new Map<string, Profile>();
    const underGrants = new Map<Permission, Set<string>>();
    const rankOf = (userId: string): number => {
        const highest = roles.highestRole(userId);
        return highest ? roles.roles.length - roles.roles.indexOf(highest) : 0;
    };
    for (const userId of people) {
        if (roles.isOwner(userId)) {
            levels.set(userId, Math.max(current.users?.[userId] ?? 0, OWNER_LEVEL));
            continue;
        }
        const permissions = permissionsOf(userId);
        if (roles.serverPermissions(userId).has("administrator")) {
            levels.set(userId, ADMIN_LEVEL);
            continue;
        }
        let mine = capabilitiesOf(permissions);
        const missesEveryone = [...everyone].some((id) => !mine.has(id));
        if (missesEveryone) {
            // A restricted member sits below everyone, so they can't keep an action everyone lacks.
            for (const id of mine) {
                if (everyone.has(id)) continue;
                const permission = capabilities.find((c) => c.id === id)!.permission;
                const users = underGrants.get(permission) ?? new Set<string>();
                users.add(userId);
                underGrants.set(permission, users);
            }
            mine = new Set([...mine].filter((id) => everyone.has(id)));
        } else if (mine.size === everyone.size) {
            levels.set(userId, 0);
            continue;
        }
        const key = [...mine].sort().join(",");
        const group = missesEveryone ? below : above;
        const profile = group.get(key) ?? { capabilities: mine, users: [], rank: 0, level: 0 };
        profile.users.push(userId);
        profile.rank = Math.max(profile.rank, rankOf(userId));
        group.set(key, profile);
    }

    // Line up the profiles above everyone from the lowest, then those below from the one nearest everyone down.
    const ascending = lineUp([...above.values()]);
    const descending = lineUp([...below.values()]).reverse();
    assignLevels(ascending, capabilities);
    descending.forEach((profile, index) => (profile.level = -(index + 1)));
    for (const profile of [...ascending, ...descending]) {
        for (const userId of profile.users) levels.set(userId, profile.level);
    }

    // Each action's threshold: the level of the lowest profile allowed it; administrators alone when nobody is.
    const thresholds = new Map<string, number>();
    const overGrants = new Map<Permission, Set<string>>();
    const lineFromBottom = [
        ...[...descending].reverse(),
        { capabilities: everyone, users: [], rank: 0, level: 0 },
        ...ascending,
    ];
    for (const capability of capabilities) {
        const lowest = lineFromBottom.find((profile) => profile.capabilities.has(capability.id));
        const threshold = lowest ? lowest.level : ADMIN_LEVEL;
        thresholds.set(capability.id, threshold);
        for (const profile of lineFromBottom) {
            if (profile.level < threshold || profile.capabilities.has(capability.id)) continue;
            const users = overGrants.get(capability.permission) ?? new Set<string>();
            profile.users.forEach((u) => users.add(u));
            if (users.size) overGrants.set(capability.permission, users);
        }
    }

    const blocked: BlockedChange[] = [];
    const content = applyToContent(current, levels, thresholds, capabilities, actor, creators, blocked);
    return {
        content,
        changed: !samePowerLevels(current, content),
        overGrants: reports(overGrants),
        underGrants: reports(underGrants),
        blocked,
    };
}

/**
 * Order profiles from the lowest: a profile always comes after every profile whose actions it includes, and among
 * profiles free to go next, the one with the lower-ranked roles goes first.
 */
function lineUp(profiles: Profile[]): Profile[] {
    const remaining = [...profiles];
    const ordered: Profile[] = [];
    const contains = (a: Profile, b: Profile): boolean =>
        a !== b &&
        a.capabilities.size > b.capabilities.size &&
        [...b.capabilities].every((id) => a.capabilities.has(id));
    while (remaining.length) {
        const free = remaining.filter((p) => !remaining.some((other) => contains(p, other)));
        free.sort(
            (a, b) => a.rank - b.rank || a.capabilities.size - b.capabilities.size || keyOf(a).localeCompare(keyOf(b)),
        );
        const next = free[0];
        ordered.push(next);
        remaining.splice(remaining.indexOf(next), 1);
    }
    return ordered;
}

const keyOf = (profile: Profile): string => [...profile.capabilities].sort().join(",");

/**
 * Give profiles above everyone rising levels between 1 and 98. Profiles with a moderation action start at 50, so other
 * Matrix apps label them moderators.
 */
function assignLevels(profiles: Profile[], capabilities: Capability[]): void {
    const moderation = new Set(capabilities.filter((c) => c.moderation).map((c) => c.id));
    let previous = 0;
    for (const profile of profiles) {
        const floor = [...profile.capabilities].some((id) => moderation.has(id)) ? MODERATOR_LEVEL : 1;
        profile.level = Math.max(previous + 1, floor);
        previous = profile.level;
    }
    // More profiles than levels between everyone and the administrators is unheard of; then they are packed tight.
    if (previous >= ADMIN_LEVEL)
        profiles.forEach((profile, index) => (profile.level = Math.min(index + 1, ADMIN_LEVEL - 1)));
}

function reports(map: Map<Permission, Set<string>>): GrantReport[] {
    return [...map].map(([permission, users]) => ({ permission, userIds: [...users].sort() }));
}

/** A threshold's value in some power levels, with Matrix's default when they leave it out. */
export function thresholdValue(content: PowerLevelsContent, threshold: Threshold): number {
    return readThreshold(content, threshold) ?? defaultThreshold(content, threshold);
}

function readThreshold(content: PowerLevelsContent, threshold: Threshold): number | undefined {
    if ("key" in threshold) return content[threshold.key];
    if ("notification" in threshold) return content.notifications?.[threshold.notification];
    return content.events?.[threshold.event];
}

/** The level Matrix uses for a threshold the content leaves out. */
function defaultThreshold(content: PowerLevelsContent, threshold: Threshold): number {
    if ("key" in threshold) return threshold.key === "invite" ? 0 : 50;
    if ("notification" in threshold) return 50;
    return TIMELINE_EVENTS.has(threshold.event) ? (content.events_default ?? 0) : (content.state_default ?? 50);
}

/**
 * Write the compiled levels and thresholds into a copy of the current content, leaving alone what Matrix would refuse
 * from the person applying them: anyone at or above their level but themselves, any level or threshold above theirs.
 */
function applyToContent(
    current: PowerLevelsContent,
    levels: Map<string, number>,
    thresholds: Map<string, number>,
    capabilities: Capability[],
    actor: { userId: string; level: number },
    creators: ReadonlySet<string>,
    blocked: BlockedChange[],
): PowerLevelsContent {
    const content: PowerLevelsContent = { ...current };
    const usersDefault = 0;
    const oldDefault = current.users_default ?? 0;
    if (oldDefault !== usersDefault && (oldDefault > actor.level || usersDefault > actor.level)) {
        blocked.push({ target: "users_default", from: oldDefault, to: usersDefault });
    } else {
        content.users_default = usersDefault;
    }
    const users: Record<string, number> = {};
    for (const [userId, level] of Object.entries(current.users ?? {})) {
        if (!creators.has(userId) && Number.isFinite(level)) users[userId] = level;
    }
    for (const [userId, level] of levels) {
        const from = current.users?.[userId] ?? oldDefault;
        if (from === level) continue;
        const mayChange = (userId === actor.userId || from < actor.level) && level <= actor.level;
        if (!mayChange) {
            blocked.push({ target: userId, from, to: level });
            continue;
        }
        users[userId] = level;
    }
    for (const [userId, level] of Object.entries(users)) {
        if (level === (content.users_default ?? 0)) delete users[userId];
    }
    content.users = users;

    const events: Record<string, number> = { ...current.events };
    const notifications: Record<string, number> = { ...current.notifications };
    for (const capability of capabilities) {
        const to = thresholds.get(capability.id)!;
        const set = readThreshold(current, capability.threshold);
        const from = set ?? defaultThreshold(current, capability.threshold);
        if (set === to) continue;
        if (from !== to && (from > actor.level || to > actor.level)) {
            blocked.push({ target: capability.id, from, to });
            continue;
        }
        const threshold = capability.threshold;
        if ("key" in threshold) content[threshold.key] = to;
        else if ("notification" in threshold) notifications[threshold.notification] = to;
        else events[threshold.event] = to;
    }
    content.events = events;
    content.notifications = notifications;
    return content;
}

/** Whether two power-level contents say the same, regardless of key order. */
export function samePowerLevels(a: PowerLevelsContent, b: PowerLevelsContent): boolean {
    return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
    }
    return JSON.stringify(value);
}
