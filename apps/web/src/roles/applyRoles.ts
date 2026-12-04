/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * Changing a server's roles and carrying the change into the power levels of every room of the server.
 *
 * A change is two steps: the role state is written into the Space, then every room's power levels are compiled from
 * the new roles and written where they changed. The second step is done by whoever made the change, with their own
 * power, so the homeserver checks it like any other edit. Rooms it could not update keep their previous levels, which
 * were valid; the role editor lists them so someone with more power can apply the roles there.
 */

import {
    ConnectionError,
    EventType,
    type MatrixClient,
    MatrixError,
    type MatrixEvent,
    type Room,
    RoomStateEvent,
    type StateEvents,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { isVideoRoom } from "../utils/video-rooms";
import { RateLimitHold } from "../utils/servers/serverChannels";
import { roomsOfServer } from "../utils/serverNickname";
import {
    capabilitiesFor,
    type CompiledRoom,
    compileRoom,
    type RoomKind,
    OWNER_LEVEL,
    thresholdValue,
} from "./compilePowerLevels";
import {
    EVERYONE_ROLE_ID,
    newRoleId,
    type Role,
    ROLE_EVENT_TYPE,
    ROLE_MEMBER_EVENT_TYPE,
    roleContent,
    roleMemberStateKey,
    ROLE_EVENTS_VERSION,
    TIMEOUT_EVENT_TYPE,
    type TimeoutEventContent,
} from "./roleEvents";
import { type Permission } from "./permissions";
import { channelOverwrites, creatorsOf, powerLevelsOf, readServerRoles } from "./RoleStore";
import { type ServerRoles } from "./ServerRoles";

/** How a room is governed by roles. */
export function roomKind(room: Room): RoomKind {
    if (room.isSpaceRoom()) return "server";
    return isVideoRoom(room) ? "voice" : "text";
}

/** Someone's level in a room, Infinity for creators who outrank everyone. */
function levelIn(room: Room, userId: string): number {
    if (creatorsOf(room).has(userId)) return Infinity;
    const content = powerLevelsOf(room);
    const level = content.users?.[userId] ?? content.users_default ?? 0;
    return Number.isFinite(level) ? level : 0;
}

/** One room's compiled levels, ready to be written. */
export interface RoomPlan {
    room: Room;
    compiled: CompiledRoom;
    /**
     * Whether the user may write the room's levels at all: they have the power to, and the room's levels have loaded.
     * A room whose levels haven't loaded yet would look like it has none, so it is never written.
     */
    writable: boolean;
}

/** Compile every room of a server the user is in from its roles, without writing anything. */
export function planServerRoles(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles = readServerRoles(space),
    now = Date.now(),
): RoomPlan[] {
    const userId = client.getSafeUserId();
    return roomsOfServer(client, space).map((room) => ({
        room,
        writable:
            !!room.currentState.getStateEvents(EventType.RoomPowerLevels, "") &&
            room.currentState.maySendStateEvent(EventType.RoomPowerLevels, userId),
        compiled: compileRoom({
            kind: roomKind(room),
            encrypted: room.hasEncryptionStateEvent(),
            roles,
            overwrites: room === space ? [] : channelOverwrites(room, roles),
            current: powerLevelsOf(room),
            creators: creatorsOf(room),
            actor: { userId, level: levelIn(room, userId) },
            now,
        }),
    }));
}

/** Whether a room's levels differ from its roles in a way the user can fix. */
export function needsWrite(plan: RoomPlan): boolean {
    return plan.writable && plan.compiled.changed;
}

/** How applying the roles to a server went. */
export interface ApplyResult {
    /** Rooms whose levels were written. */
    updated: Room[];
    /** Rooms the homeserver refused to update, with its reason. */
    failed: Array<{ room: Room; error: unknown }>;
    /** Rooms updated only in part, because some levels needed more power than the user has. */
    partial: RoomPlan[];
}

/** How many rooms are written at once: enough to be quick, few enough not to run straight into rate limits. */
const CONCURRENCY = 3;

/**
 * Shared by every role write. Homeservers count state events against the user's allowance for messages, and saving
 * roles on a large server writes one event per channel, so running into the limit is expected rather than an error.
 */
export const roleWriteLimit = new RateLimitHold();

/** How many times one write waits out the rate limit before giving up, so a homeserver that never relents can't hang it. */
const MAX_RATE_LIMIT_WAITS = 30;

/** How many times a write lost to the network or a homeserver error is tried again, doubling the wait from a second. */
const MAX_TRANSIENT_RETRIES = 3;

/** Whether a failed request may well work if simply tried again. */
function isTransient(error: unknown): boolean {
    if (error instanceof ConnectionError) return true;
    return error instanceof MatrixError && error.httpStatus !== undefined && error.httpStatus >= 500;
}

/**
 * Write one state event, giving its event ID. While the homeserver refuses it for coming too soon, it waits as long as
 * asked and tries again; `onWait` is told when that starts and ends. Network and homeserver errors are tried again a
 * few times. Anything else, such as a lack of power, fails at once.
 */
export async function sendRoleState(
    client: MatrixClient,
    roomId: string,
    type: string,
    content: object,
    stateKey: string,
    onWait?: (waiting: boolean) => void,
): Promise<string> {
    let rateLimited = 0;
    let transient = 0;
    for (;;) {
        if (roleWriteLimit.holding) {
            onWait?.(true);
            await roleWriteLimit.wait();
            onWait?.(false);
        }
        try {
            const { event_id: eventId } = await client.sendStateEvent(
                roomId,
                type as keyof StateEvents,
                content as StateEvents[keyof StateEvents],
                stateKey,
            );
            return eventId;
        } catch (error) {
            if (rateLimited < MAX_RATE_LIMIT_WAITS && roleWriteLimit.hold(error)) {
                rateLimited++;
                continue;
            }
            if (transient < MAX_TRANSIENT_RETRIES && isTransient(error)) {
                await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** transient++));
                continue;
            }
            throw error;
        }
    }
}

/** How applying the roles to a server went. */
export interface ApplyResult {
    /** Rooms whose levels were written. */
    updated: Room[];
    /** Rooms the homeserver refused to update, with its reason. */
    failed: Array<{ room: Room; error: unknown }>;
    /** Rooms updated only in part, because some levels needed more power than the user has. */
    partial: RoomPlan[];
}

/** How far applying the roles has got. */
export interface ApplyProgress {
    done: number;
    total: number;
    /** Whether it is waiting for the homeserver's rate limit to pass. */
    waiting: boolean;
}

/*
 * Applies started on this device and not yet finished, so an apply cut short by the app closing is finished the next
 * time it opens (see RoleRepair). Kept per user, as `{ [spaceId]: startedAt }`.
 */
const JOURNAL_KEY = "aether_roles_applying";

function readJournal(userId: string): Record<string, number> {
    try {
        const all = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? "{}");
        const mine = all?.[userId];
        return mine && typeof mine === "object" ? mine : {};
    } catch {
        return {};
    }
}

function writeJournal(userId: string, change: (journal: Record<string, number>) => void): void {
    try {
        const all = JSON.parse(localStorage.getItem(JOURNAL_KEY) ?? "{}") ?? {};
        const mine = { ...all[userId] };
        change(mine);
        if (Object.keys(mine).length) all[userId] = mine;
        else delete all[userId];
        localStorage.setItem(JOURNAL_KEY, JSON.stringify(all));
    } catch (error) {
        // Without storage an interrupted apply is only found by the out-of-date check; nothing else depends on it.
        logger.warn("Could not record the roles being applied", error);
    }
}

/** How long an unfinished apply is remembered: past that the roles have surely been applied or changed since. */
const JOURNAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The servers whose roles this device started applying and never finished, oldest first. */
export function interruptedApplies(userId: string): string[] {
    const now = Date.now();
    return Object.entries(readJournal(userId))
        .filter(([, startedAt]) => typeof startedAt === "number" && now - startedAt < JOURNAL_MAX_AGE_MS)
        .sort(([, a], [, b]) => a - b)
        .map(([spaceId]) => spaceId);
}

/** Applies running now, by server, so a second one waits for the first and then only writes what is still left. */
const running = new Map<string, Promise<ApplyResult>>();

/** Whether roles are being applied to a server right now. */
export function isApplying(spaceId: string): boolean {
    return running.has(spaceId);
}

/**
 * Write the levels of every room of a server whose levels differ from what its roles say. The server room goes first:
 * its levels decide who may manage roles, and its stamp decides who the owners are.
 *
 * Applies to one server run one after another. Without `roles`, the roles are read when this apply's turn comes, so
 * it writes what the server says by then.
 */
export function applyServerRoles(
    client: MatrixClient,
    space: Room,
    roles?: ServerRoles,
    onProgress?: (progress: ApplyProgress) => void,
): Promise<ApplyResult> {
    const previous = running.get(space.roomId);
    const run = async (): Promise<ApplyResult> => applyNow(client, space, roles ?? readServerRoles(space), onProgress);
    const next = previous ? previous.then(run, run) : run();
    running.set(space.roomId, next);
    const clear = (): void => {
        if (running.get(space.roomId) === next) running.delete(space.roomId);
    };
    next.then(clear, clear);
    return next;
}

async function applyNow(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles,
    onProgress?: (progress: ApplyProgress) => void,
): Promise<ApplyResult> {
    const userId = client.getSafeUserId();
    const plans = planServerRoles(client, space, roles).filter(needsWrite);
    const result: ApplyResult = { updated: [], failed: [], partial: [] };
    if (!plans.length) return result;

    let done = 0;
    let waiting = 0;
    const report = (): void => onProgress?.({ done, total: plans.length, waiting: waiting > 0 });
    const onWait = (starts: boolean): void => {
        waiting += starts ? 1 : -1;
        report();
    };
    report();
    writeJournal(userId, (journal) => {
        journal[space.roomId] = Date.now();
    });
    const write = async (plan: RoomPlan): Promise<void> => {
        try {
            // Keys of the current content the roles don't govern are kept as they are.
            await sendRoleState(client, plan.room.roomId, EventType.RoomPowerLevels, plan.compiled.content, "", onWait);
            result.updated.push(plan.room);
            if (plan.compiled.blocked.length) result.partial.push(plan);
        } catch (error) {
            logger.warn(`Could not apply roles to ${plan.room.roomId}`, error);
            result.failed.push({ room: plan.room, error });
        }
        done++;
        report();
    };
    const [first, ...rest] = [...plans].sort((a, b) => Number(b.room === space) - Number(a.room === space));
    await write(first);
    const queue = [...rest];
    await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
            for (let plan = queue.shift(); plan; plan = queue.shift()) await write(plan);
        }),
    );
    // A room the homeserver refused is still out of date; it shows on the Roles page rather than being retried here.
    writeJournal(userId, (journal) => {
        delete journal[space.roomId];
    });
    return result;
}

/** Write one role's event, giving its event ID. */
export async function saveRole(client: MatrixClient, space: Room, role: Role): Promise<string> {
    const { id, sender: _sender, unconfirmed: _unconfirmed, ...rest } = role;
    return sendRoleState(client, space.roomId, ROLE_EVENT_TYPE, roleContent(rest), id);
}

/**
 * Delete a role, giving the event ID. Who held it stops holding it, since a grant only counts for a role that exists.
 */
export async function deleteRole(client: MatrixClient, space: Room, roleId: string): Promise<string> {
    if (roleId === EVERYONE_ROLE_ID) throw new Error("The everyone role cannot be deleted");
    return sendRoleState(client, space.roomId, ROLE_EVENT_TYPE, {}, roleId);
}

/** Where a role goes when placed between two others: halfway, so only that role's event is written. */
export function positionBetween(above: number | undefined, below: number): number {
    return above === undefined ? below + 1 : (above + below) / 2;
}

/**
 * A new role granting nothing, placed just above the everyone role as Discord does. `copyOf` duplicates a role instead,
 * placed just above it, with only the permissions `actorId` may grant.
 */
export function newRole(roles: ServerRoles, name: string, actorId: string, copyOf?: Role): Role {
    if (copyOf) {
        const index = roles.roles.findIndex((role) => role.id === copyOf.id);
        const allowed = roles.permissionsEditableBy(actorId, copyOf);
        return {
            ...copyOf,
            id: newRoleId(),
            name,
            position: positionBetween(roles.roles[index - 1]?.position, copyOf.position),
            permissions: new Set([...copyOf.permissions].filter((permission) => allowed.has(permission))),
            unknownPermissions: [...copyOf.unknownPermissions],
            sender: undefined,
            unconfirmed: undefined,
        };
    }
    const lowest = roles.roles.at(-1)?.position;
    return {
        id: newRoleId(),
        name,
        position: lowest === undefined ? 1 : lowest > 1 ? lowest - 1 : lowest / 2,
        hoist: false,
        mentionable: false,
        permissions: new Set(),
        unknownPermissions: [],
    };
}

/** The role a drag moved, from the order before and after: the one whose removal leaves both the same. */
export function movedRole(before: readonly string[], after: readonly string[]): string | undefined {
    if (before.length !== after.length || before.join() === after.join()) return undefined;
    return after.find((id) => {
        const rest = (list: readonly string[]): string => list.filter((other) => other !== id).join();
        return rest(before) === rest(after);
    });
}

/** Give a member a role, or take it away, giving the event ID. */
export async function setRoleHeld(
    client: MatrixClient,
    space: Room,
    roleId: string,
    userId: string,
    held: boolean,
): Promise<string> {
    return sendRoleState(
        client,
        space.roomId,
        ROLE_MEMBER_EVENT_TYPE,
        held ? { v: ROLE_EVENTS_VERSION } : {},
        roleMemberStateKey(roleId, userId),
    );
}

/** How long to wait for a written event to come back through sync. */
const ECHO_TIMEOUT_MS = 10_000;

/**
 * Wait until an event this app wrote to a room's state comes back through sync, so it is read the way everyone else
 * reads it. Gives false when it took too long.
 */
export function waitForStateEcho(client: MatrixClient, room: Room, eventId: string): Promise<boolean> {
    const seen = (): boolean =>
        [ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE, TIMEOUT_EVENT_TYPE].some((type) =>
            room.currentState.getStateEvents(type).some((event) => event.getId() === eventId),
        );
    if (seen()) return Promise.resolve(true);
    return new Promise((resolve) => {
        const done = (echoed: boolean): void => {
            client.off(RoomStateEvent.Events, onEvent);
            clearTimeout(timer);
            resolve(echoed);
        };
        const onEvent = (event: MatrixEvent): void => {
            if (event.getId() === eventId) done(true);
        };
        const timer = setTimeout(() => done(false), ECHO_TIMEOUT_MS);
        client.on(RoomStateEvent.Events, onEvent);
    });
}

/**
 * Give a member a role, or take it away, then carry the change into the server's rooms. Their levels follow from it,
 * so a role given here grants its permissions as soon as this returns.
 */
export async function giveRole(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles,
    roleId: string,
    userId: string,
    held: boolean,
): Promise<ApplyResult> {
    const current = roles.rolesOf(userId).map((role) => role.id);
    const next = held ? [...new Set([...current, roleId])] : current.filter((id) => id !== roleId);
    const eventId = await setRoleHeld(client, space, roleId, userId, held);
    const echoed = await waitForStateEcho(client, space, eventId);
    return applyServerRoles(client, space, echoed ? undefined : roles.withMemberRoles(userId, next));
}

/**
 * Time a member out until `until`, or lift their timeout with undefined, then carry it into the server's rooms: while
 * it lasts they sit below everyone there, so the homeserver refuses their messages, reactions and calls. `onRecorded`
 * is called once the server has recorded it, before the rooms are updated.
 */
export async function setMemberTimeout(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles,
    userId: string,
    until: number | undefined,
    reason?: string,
    onRecorded?: () => void,
): Promise<ApplyResult> {
    const content: TimeoutEventContent | Record<string, never> =
        until === undefined ? {} : { v: ROLE_EVENTS_VERSION, until, ...(reason ? { reason } : {}) };
    const eventId = await sendRoleState(client, space.roomId, TIMEOUT_EVENT_TYPE, content, userId);
    onRecorded?.();
    const echoed = await waitForStateEcho(client, space, eventId);
    return applyServerRoles(client, space, echoed ? undefined : roles.withTimeout(userId, until));
}

/** What setting up roles on a server that has none will create, so nothing anyone may do today changes. */
export interface RoleSetup {
    everyone: Role;
    roles: Array<{ role: Role; members: string[] }>;
}

/**
 * Roles matching what a server's power levels allow today: the everyone role gets what people without a level may
 * do, and each level between them and the administrators becomes a role ("Moderator" at 50, as Matrix apps call it)
 * granting what that level may do, given to the people at that level. Administrators stay owners.
 */
export function proposeRoleSetup(client: MatrixClient, space: Room, roles: ServerRoles): RoleSetup {
    const rooms = roomsOfServer(client, space);
    const textChannel = rooms.find((room) => roomKind(room) === "text");
    const voiceChannel = rooms.find((room) => roomKind(room) === "voice");
    const permitted = (level: number): Set<Permission> => {
        const permissions = new Set<Permission>();
        const check = (room: Room | undefined): void => {
            if (!room) return;
            const content = powerLevelsOf(room);
            for (const capability of capabilitiesFor(roomKind(room), room.hasEncryptionStateEvent())) {
                if (level >= thresholdValue(content, capability.threshold)) permissions.add(capability.permission);
            }
        };
        [space, textChannel, voiceChannel].forEach(check);
        return permissions;
    };

    const spaceLevels = powerLevelsOf(space);
    const usersDefault = spaceLevels.users_default ?? 0;
    const everyone: Role = { ...roles.everyone, permissions: permitted(usersDefault) };
    const byLevel = new Map<number, string[]>();
    for (const [userId, level] of Object.entries(spaceLevels.users ?? {})) {
        if (typeof level !== "number" || level <= usersDefault || level >= OWNER_LEVEL || roles.isOwner(userId))
            continue;
        byLevel.set(level, [...(byLevel.get(level) ?? []), userId]);
    }
    const levels = [...byLevel.keys()].sort((a, b) => b - a);
    return {
        everyone,
        roles: levels.map((level, index) => ({
            role: {
                id: newRoleId(),
                name: level === 50 ? "Moderator" : `Level ${level}`,
                position: levels.length - index,
                hoist: true,
                mentionable: false,
                permissions: permitted(level),
                unknownPermissions: [],
            },
            members: byLevel.get(level)!.sort(),
        })),
    };
}

/** Create the roles of a {@link RoleSetup}: the everyone role, each role, then who holds them. */
export async function writeRoleSetup(client: MatrixClient, space: Room, setup: RoleSetup): Promise<void> {
    await saveRole(client, space, setup.everyone);
    for (const { role, members } of setup.roles) {
        await saveRole(client, space, role);
        for (const userId of members) await setRoleHeld(client, space, role.id, userId, true);
    }
}
