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
    CHANNEL_PERMISSIONS_EVENT_TYPE,
    type ChannelPermissionsEventContent,
    EVERYONE_ROLE_ID,
    newRoleId,
    type PermissionOverwrite,
    type Role,
    type RoleEventContent,
    ROLE_EVENT_TYPE,
    ROLE_MEMBER_EVENT_TYPE,
    roleContent,
    roleMemberStateKey,
    ROLE_EVENTS_VERSION,
    TIMEOUT_EVENT_TYPE,
    type TimeoutEventContent,
} from "./roleEvents";
import { type Permission } from "./permissions";
import { channelOverwrites, creatorsOf, hasChannelOverwrites, powerLevelsOf, readServerRoles } from "./RoleStore";
import { type ServerRoles } from "./ServerRoles";
import {
    type ChannelAccessPlan,
    hasAccessWork,
    hasBlockedAccess,
    joinedMembersOf,
    planChannelAccess,
} from "./channelAccess";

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
    /** Who has to be let in or removed for the channel's members to be who may view it; none for most rooms. */
    access?: ChannelAccessPlan;
}

/** Choices for planning and applying roles. */
export interface ApplyOptions {
    /** By channel, people to invite even if they once left it on their own, because a manager just gave them access. */
    reinvite?: ReadonlyMap<string, ReadonlySet<string>>;
    /** Only let people in and out of private channels, leaving power levels to whoever changed the roles. */
    accessOnly?: boolean;
}

/** Compile every room of a server the user is in from its roles, without writing anything. */
export function planServerRoles(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles = readServerRoles(space),
    now = Date.now(),
    options: ApplyOptions = {},
): RoomPlan[] {
    const userId = client.getSafeUserId();
    let serverMembers: Set<string> | undefined;
    return roomsOfServer(client, space).map((room) => {
        const overwrites = room === space ? [] : channelOverwrites(room, roles);
        const writable =
            !!room.currentState.getStateEvents(EventType.RoomPowerLevels, "") &&
            room.currentState.maySendStateEvent(EventType.RoomPowerLevels, userId);
        const compiled = compileRoom({
            kind: roomKind(room),
            encrypted: room.hasEncryptionStateEvent(),
            roles,
            overwrites,
            current: powerLevelsOf(room),
            creators: creatorsOf(room),
            actor: { userId, level: levelIn(room, userId) },
            now,
        });
        // Members are let in and out once the levels are written, so the levels to come decide who may do it.
        const levels = writable && !options.accessOnly ? compiled.content : powerLevelsOf(room);
        const reinvite = options.reinvite?.get(room.roomId);
        // The server's members are read once, and only when one of its channels has overrides.
        const access = hasChannelOverwrites(room)
            ? planChannelAccess(
                  room,
                  space,
                  (serverMembers ??= joinedMembersOf(space)),
                  roles,
                  overwrites,
                  userId,
                  levels,
                  reinvite,
              )
            : undefined;
        return { room, writable, compiled, access };
    });
}

/** Whether a room's levels differ from its roles in a way the user can fix. */
function needsLevels(plan: RoomPlan): boolean {
    return plan.writable && plan.compiled.changed;
}

/** Whether a room differs from its roles in a way the user can fix: its levels, or who is in it. */
export function needsWrite(plan: RoomPlan): boolean {
    return needsLevels(plan) || hasAccessWork(plan.access);
}

/** Whether part of what a room needs is beyond the user's power. */
export function isBlocked(plan: RoomPlan): boolean {
    return plan.compiled.blocked.length > 0 || hasBlockedAccess(plan.access);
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
 * Shared by the invites into private channels, which homeservers count apart from other requests: Synapse lets a
 * user send a burst of 10, then one every few seconds.
 */
export const roleInviteLimit = new RateLimitHold();

/**
 * Make one request. While the homeserver refuses it for coming too soon, it waits as long as asked and tries again;
 * `onWait` is told when that starts and ends. Network and homeserver errors are tried again a few times. Anything
 * else, such as a lack of power, fails at once.
 */
async function withRetries<T>(
    limit: RateLimitHold,
    request: () => Promise<T>,
    onWait?: (waiting: boolean) => void,
): Promise<T> {
    let rateLimited = 0;
    let transient = 0;
    for (;;) {
        if (limit.holding) {
            onWait?.(true);
            await limit.wait();
            onWait?.(false);
        }
        try {
            return await request();
        } catch (error) {
            if (rateLimited < MAX_RATE_LIMIT_WAITS && limit.hold(error)) {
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

/** Write one state event, giving its event ID, waiting out rate limits as {@link withRetries} does. */
export async function sendRoleState(
    client: MatrixClient,
    roomId: string,
    type: string,
    content: object,
    stateKey: string,
    onWait?: (waiting: boolean) => void,
): Promise<string> {
    const { event_id: eventId } = await withRetries(
        roleWriteLimit,
        () =>
            client.sendStateEvent(
                roomId,
                type as keyof StateEvents,
                content as StateEvents[keyof StateEvents],
                stateKey,
            ),
        onWait,
    );
    return eventId;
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
    options: ApplyOptions = {},
): Promise<ApplyResult> {
    const previous = running.get(space.roomId);
    const run = async (): Promise<ApplyResult> =>
        applyNow(client, space, roles ?? readServerRoles(space), onProgress, options);
    const next = previous ? previous.then(run, run) : run();
    running.set(space.roomId, next);
    const clear = (): void => {
        if (running.get(space.roomId) === next) running.delete(space.roomId);
    };
    next.then(clear, clear);
    return next;
}

/**
 * Load the members of a server and of its channels with overrides, where the client loads them lazily: who is let in
 * or out of a private channel depends on who is in it and in the server.
 */
async function loadMembers(client: MatrixClient, space: Room): Promise<void> {
    const rooms = roomsOfServer(client, space).filter((room) => room === space || hasChannelOverwrites(room));
    await Promise.all(
        rooms.map((room) =>
            room
                .loadMembersIfNeeded()
                .catch((error) => logger.warn(`Could not load the members of ${room.roomId}`, error)),
        ),
    );
}

async function applyNow(
    client: MatrixClient,
    space: Room,
    roles: ServerRoles,
    onProgress?: (progress: ApplyProgress) => void,
    options: ApplyOptions = {},
): Promise<ApplyResult> {
    const userId = client.getSafeUserId();
    await loadMembers(client, space);
    const plans = planServerRoles(client, space, roles, Date.now(), options).filter((plan) =>
        options.accessOnly ? hasAccessWork(plan.access) : needsWrite(plan),
    );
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
        let failure: unknown;
        if (!options.accessOnly && needsLevels(plan)) {
            try {
                // Keys of the current content the roles don't govern are kept as they are.
                const { content } = plan.compiled;
                await sendRoleState(client, plan.room.roomId, EventType.RoomPowerLevels, content, "", onWait);
            } catch (error) {
                logger.warn(`Could not apply roles to ${plan.room.roomId}`, error);
                failure = error;
            }
        }
        // Even when the levels failed, people who may no longer see a private channel are still taken out of it.
        if (plan.access) failure ??= await applyAccess(client, plan.room, plan.access, onWait);
        if (failure === undefined) result.updated.push(plan.room);
        else result.failed.push({ room: plan.room, error: failure });
        if (isBlocked(plan)) result.partial.push(plan);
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

/**
 * Let people in and out of a channel as its access plan says: the join rules first, so a channel being made private
 * takes no one new, then removals, then invites. Gives the first error, or undefined when everything went through.
 */
async function applyAccess(
    client: MatrixClient,
    room: Room,
    plan: ChannelAccessPlan,
    onWait: (waiting: boolean) => void,
): Promise<unknown> {
    let failure: unknown;
    const attempt = async (what: string, request: () => Promise<unknown>, limit = roleWriteLimit): Promise<void> => {
        try {
            await withRetries(limit, request, onWait);
        } catch (error) {
            logger.warn(`Could not ${what} in ${room.roomId}`, error);
            failure ??= error;
        }
    };
    if (plan.joinRules) {
        const joinRules = plan.joinRules;
        await attempt("set the join rules", () =>
            client.sendStateEvent(
                room.roomId,
                EventType.RoomJoinRules,
                joinRules as StateEvents[EventType.RoomJoinRules],
                "",
            ),
        );
        // Opening the channel up again is all a public channel needs; closing it must work before anyone is let in.
        if (failure !== undefined && plan.isPrivate) return failure;
    }
    for (const userId of plan.remove) await attempt(`remove ${userId}`, () => client.kick(room.roomId, userId));
    for (const userId of plan.invite) {
        await attempt(`invite ${userId}`, () => client.invite(room.roomId, userId), roleInviteLimit);
    }
    return failure;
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

/** The gap left between roles when they are spread out again, so later placements fit without moving anything. */
const POSITION_STEP = 100;

/**
 * Where every role whose place changes goes, so that `roleId` sits where it is in `order` (the roles from the highest to
 * the lowest, without the everyone role). `roleId` may be a role that doesn't exist yet.
 *
 * Positions are whole numbers above zero: the homeserver refuses fractions in events, and a role nobody trusted yet
 * ranks at zero (see ServerRoles.ts). When there is room between the neighbours, only `roleId` moves. Otherwise the
 * roles from it down are spread out again, taking in the roles above it one by one until they fit. Gives undefined when
 * that would move a role `actorId` can't manage.
 */
export function placeRole(
    roles: ServerRoles,
    order: readonly string[],
    roleId: string,
    actorId: string,
): Map<string, number> | undefined {
    const index = order.indexOf(roleId);
    if (index < 0) return undefined;
    const position = (id: string): number => Math.max(0, Math.floor(roles.role(id)?.position ?? 0));
    const above = order[index - 1];
    const below = order[index + 1];
    const floor = below === undefined ? 0 : position(below);
    if (above === undefined) return new Map([[roleId, floor + 1]]);
    if (position(above) - floor >= 2) return new Map([[roleId, Math.floor((position(above) + floor) / 2)]]);

    const movable = (id: string): boolean => {
        const role = roles.role(id);
        return id === roleId || (!!role && roles.canManageRole(actorId, role));
    };
    for (let start = index; start >= 0; start--) {
        const segment = order.slice(start);
        if (!movable(order[start])) return undefined;
        const ceilingId = order[start - 1];
        const ceiling = ceilingId === undefined ? Infinity : position(ceilingId);
        if (ceiling !== Infinity && ceiling - 1 < segment.length) continue;
        if (!segment.every(movable)) return undefined;
        const moves = new Map<string, number>();
        segment.forEach((id, i) => {
            const rank = segment.length - i;
            const next =
                ceiling === Infinity ? rank * POSITION_STEP : Math.floor((ceiling * rank) / (segment.length + 1));
            if (id === roleId || next !== position(id)) moves.set(id, next);
        });
        return moves;
    }
    return undefined;
}

/**
 * The events to write to move roles, in the order to write them. Roles whose events are gone are skipped.
 *
 * Writing a role vouches for what it grants, so only the permissions that already count are written: the ones waiting
 * for someone who can grant them are dropped, as {@link saveRole} does, and never confirmed by a move. For permissions
 * this app doesn't know it can't tell, so an owner's move keeps them only from a role an owner wrote.
 */
function moveWrites(
    space: Room,
    moves: ReadonlyMap<string, number>,
    actorId: string,
): Array<{ id: string; content: RoleEventContent; sender: string }> {
    const roles = readServerRoles(space);
    const writes = [...moves].flatMap(([id, position]) => {
        const role = roles.role(id);
        const written = space.currentState.getStateEvents(ROLE_EVENT_TYPE, id)?.getContent<RoleEventContent>();
        if (!role || !written) return [];
        const vouches = roles.isOwner(actorId) && !(role.sender && roles.isOwner(role.sender));
        const permissions = [...role.permissions, ...(vouches ? [] : role.unknownPermissions)];
        const content = { ...written, position, permissions };
        return [{ id, content, position, sender: actorId, rising: position > role.position }];
    });
    // Roles going up move from the highest down, then roles going down from the lowest up, so the roles keep their
    // order between writes and nobody's rank flips while the moves arrive one by one.
    writes.sort((a, b) =>
        a.rising !== b.rising ? (a.rising ? -1 : 1) : a.rising ? b.position - a.position : a.position - b.position,
    );
    return writes.map(({ id, content, sender }) => ({ id, content, sender }));
}

/**
 * Whether roles still grant what they do now, at the places planned, once `actorId` moves them. Moving a role makes
 * `actorId` its last editor, so its permissions then only count as far as they can grant them, without counting what
 * they hold through the moved roles themselves.
 */
export function movesKeepPermissions(space: Room, moves: ReadonlyMap<string, number>, actorId: string): boolean {
    const before = readServerRoles(space);
    const writes = moveWrites(space, moves, actorId);
    const after = readServerRoles(space, writes);
    return writes.every(({ id }) => {
        const was = before.role(id)!;
        const is = after.role(id);
        if (!is || is.position !== moves.get(id) || is.permissions.size !== was.permissions.size) return false;
        // Nobody can tell whether a moderator may grant a permission this app doesn't know.
        if (was.unknownPermissions.length && !before.isOwner(actorId) && was.sender !== actorId) return false;
        return [...was.permissions].every((permission) => is.permissions.has(permission));
    });
}

/** What moving roles came to. */
export interface MoveResult {
    /** The roles moved, and where to. */
    moved: Map<string, number>;
    /** The ID of the last event written. */
    eventId?: string;
    /** Why the homeserver refused a move. The roles after it were left where they were. */
    error?: unknown;
}

/**
 * Move roles to new positions, as {@link placeRole} plans, keeping everything else they are. Stops at the first move
 * refused, telling which went through, so the server's rooms can still follow those.
 *
 * Others may change the roles while the moves wait their turn, so each is worked out again, and checked with
 * {@link movesKeepPermissions}, right before every attempt to write it.
 */
export async function moveRoles(
    client: MatrixClient,
    space: Room,
    moves: ReadonlyMap<string, number>,
): Promise<MoveResult> {
    const me = client.getSafeUserId();
    const result: MoveResult = { moved: new Map() };
    try {
        for (const { id } of moveWrites(space, moves, me)) {
            const { event_id: eventId } = await withRetries(roleWriteLimit, async () => {
                const content = moveWrites(space, moves, me).find((write) => write.id === id)?.content;
                if (!content || !movesKeepPermissions(space, moves, me)) {
                    throw new Error("The roles changed while they were being moved");
                }
                return client.sendStateEvent(space.roomId, ROLE_EVENT_TYPE as keyof StateEvents, content as never, id);
            });
            result.eventId = eventId;
            result.moved.set(id, moves.get(id)!);
        }
    } catch (error) {
        result.error = error;
    }
    return result;
}

/** These roles with some roles at new positions. For previews and checks. */
export function withMoves(roles: ServerRoles, moves: ReadonlyMap<string, number>): ServerRoles {
    let moved = roles;
    for (const [roleId, position] of moves) {
        const role = moved.role(roleId);
        if (role) moved = moved.withRole({ ...role, position });
    }
    return moved;
}

/**
 * A new role granting nothing, placed just above the everyone role as Discord does. `copyOf` duplicates a role instead,
 * with only the permissions `actorId` may grant. Its position is left for {@link placeRole} to decide.
 */
export function newRole(roles: ServerRoles, name: string, actorId: string, copyOf?: Role): Role {
    if (copyOf) {
        const allowed = roles.permissionsEditableBy(actorId, copyOf);
        return {
            ...copyOf,
            id: newRoleId(),
            name,
            position: 0,
            permissions: new Set([...copyOf.permissions].filter((permission) => allowed.has(permission))),
            unknownPermissions: [...copyOf.unknownPermissions],
            sender: undefined,
            unconfirmed: undefined,
        };
    }
    return {
        id: newRoleId(),
        name,
        position: 0,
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
        [ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE, TIMEOUT_EVENT_TYPE, CHANNEL_PERMISSIONS_EVENT_TYPE].some((type) =>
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

/**
 * Write a channel's overrides, then carry them into the channel: its levels, and for a private channel who is in it.
 * `added` are members just given access by name, who are invited back even if they once left the channel.
 * `onRecorded` is called once the homeserver has recorded the overrides, before the channel is updated.
 */
export async function setChannelOverwrites(
    client: MatrixClient,
    space: Room,
    room: Room,
    overwrites: readonly PermissionOverwrite[],
    added: ReadonlySet<string> = new Set(),
    onProgress?: (progress: ApplyProgress) => void,
    onRecorded?: () => void,
): Promise<ApplyResult> {
    const content: ChannelPermissionsEventContent = {
        v: ROLE_EVENTS_VERSION,
        overwrites: overwrites
            .filter((overwrite) => overwrite.allow.length > 0 || overwrite.deny.length > 0)
            .map(({ type, id, allow, deny }) => ({ type, id, allow: [...allow], deny: [...deny] })),
    };
    const eventId = await sendRoleState(client, room.roomId, CHANNEL_PERMISSIONS_EVENT_TYPE, content, "");
    onRecorded?.();
    // Who is let in or out is read from the channel's state, so the overrides have to be there first.
    await waitForStateEcho(client, room, eventId);
    return applyServerRoles(client, space, undefined, onProgress, { reinvite: new Map([[room.roomId, added]]) });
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
