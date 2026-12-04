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
    EventType,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomStateEvent,
    type StateEvents,
} from "matrix-js-sdk/src/matrix";

import { isVideoRoom } from "../utils/video-rooms";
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
}

/** Compile every room of a server the user is in from its roles, without writing anything. */
export function planServerRoles(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles = readServerRoles(space),
): RoomPlan[] {
    const userId = client.getSafeUserId();
    return roomsOfServer(client, space).map((room) => ({
        room,
        compiled: compileRoom({
            kind: roomKind(room),
            encrypted: room.hasEncryptionStateEvent(),
            roles,
            overwrites: room === space ? [] : channelOverwrites(room),
            current: powerLevelsOf(room),
            creators: creatorsOf(room),
            actor: { userId, level: levelIn(room, userId) },
        }),
    }));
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

/** How many rooms are written at once: enough to be quick, few enough to stay under rate limits. */
const CONCURRENCY = 3;

/**
 * Write the levels of every room of a server whose levels differ from what its roles say. The server room goes first:
 * its levels decide who may manage roles, and its stamp decides who the owners are.
 */
export async function applyServerRoles(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles = readServerRoles(space),
    onProgress?: (done: number, total: number) => void,
): Promise<ApplyResult> {
    const plans = planServerRoles(client, space, roles).filter((plan) => plan.compiled.changed);
    const result: ApplyResult = { updated: [], failed: [], partial: [] };
    let done = 0;
    onProgress?.(0, plans.length);
    const write = async (plan: RoomPlan): Promise<void> => {
        try {
            await client.sendStateEvent(
                plan.room.roomId,
                EventType.RoomPowerLevels,
                // Keys of the current content the roles don't govern are kept as they are.
                plan.compiled.content,
                "",
            );
            result.updated.push(plan.room);
            if (plan.compiled.blocked.length) result.partial.push(plan);
        } catch (error) {
            result.failed.push({ room: plan.room, error });
        }
        onProgress?.(++done, plans.length);
    };
    const [first, ...rest] = [...plans].sort((a, b) => Number(b.room === space) - Number(a.room === space));
    if (first) await write(first);
    const queue = [...rest];
    await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
            for (let plan = queue.shift(); plan; plan = queue.shift()) await write(plan);
        }),
    );
    return result;
}

/** Write one role's event, giving its event ID. */
export async function saveRole(client: MatrixClient, space: Room, role: Role): Promise<string> {
    const { id, sender: _sender, unconfirmed: _unconfirmed, ...rest } = role;
    const { event_id: eventId } = await client.sendStateEvent(
        space.roomId,
        ROLE_EVENT_TYPE as keyof StateEvents,
        roleContent(rest) as StateEvents[keyof StateEvents],
        id,
    );
    return eventId;
}

/**
 * Delete a role, giving the event ID. Who held it stops holding it, since a grant only counts for a role that exists.
 */
export async function deleteRole(client: MatrixClient, space: Room, roleId: string): Promise<string> {
    if (roleId === EVERYONE_ROLE_ID) throw new Error("The everyone role cannot be deleted");
    const { event_id: eventId } = await client.sendStateEvent(
        space.roomId,
        ROLE_EVENT_TYPE as keyof StateEvents,
        {} as never,
        roleId,
    );
    return eventId;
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
    const { event_id: eventId } = await client.sendStateEvent(
        space.roomId,
        ROLE_MEMBER_EVENT_TYPE as keyof StateEvents,
        (held ? { v: ROLE_EVENTS_VERSION } : {}) as StateEvents[keyof StateEvents],
        roleMemberStateKey(roleId, userId),
    );
    return eventId;
}

/** How long to wait for a written event to come back through sync. */
const ECHO_TIMEOUT_MS = 10_000;

/**
 * Wait until an event this app wrote to a room's state comes back through sync, so it is read the way everyone else
 * reads it. Gives false when it took too long.
 */
export function waitForStateEcho(client: MatrixClient, room: Room, eventId: string): Promise<boolean> {
    const seen = (): boolean =>
        [ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE].some((type) =>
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
    return applyServerRoles(client, space, echoed ? readServerRoles(space) : roles.withMemberRoles(userId, next));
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
