import {
    EventType,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomStateEvent,
    TypedEventEmitter,
} from "matrix-js-sdk/src/matrix";
import { shouldUseHydraForRoomVersion } from "matrix-js-sdk/src/utils/roomVersion";

import { OWNER_LEVEL, type PowerLevelsContent } from "./compilePowerLevels";
import {
    CHANNEL_PERMISSIONS_EVENT_TYPE,
    holdsRole,
    parseRoleMemberStateKey,
    type PermissionOverwrite,
    readOverwrites,
    readTimeoutUntil,
    ROLE_EVENT_TYPE,
    ROLE_MEMBER_EVENT_TYPE,
    TIMEOUT_EVENT_TYPE,
} from "./roleEvents";
import { type RoleGrantInput, type RoleEventInput, ServerRoles, type TimeoutInput } from "./ServerRoles";
import { serverOfRoom } from "../utils/serverNickname";

export enum RoleStoreEvent {
    /** A server's roles, or who holds them, changed. Passes the server's room ID. */
    Changed = "changed",
}

type EventHandlerMap = { [RoleStoreEvent.Changed]: (spaceId: string) => void };

/** The state a server's roles are read from: a change to any of these in a Space changes its roles. */
const ROLE_STATE = new Set<string>([
    ROLE_EVENT_TYPE,
    ROLE_MEMBER_EVENT_TYPE,
    TIMEOUT_EVENT_TYPE,
    EventType.RoomPowerLevels,
    EventType.RoomCreate,
]);

/** A room's creators where they outrank everyone (room version 12 onwards), otherwise none. */
export function creatorsOf(room: Room): Set<string> {
    const create = room.currentState.getStateEvents(EventType.RoomCreate, "");
    if (!create || !shouldUseHydraForRoomVersion(room.getVersion())) return new Set();
    const additional = create.getContent().additional_creators;
    return new Set([
        create.getSender()!,
        ...(Array.isArray(additional) ? additional.filter((u) => typeof u === "string") : []),
    ]);
}

/** A room's power levels, as they stand. */
export function powerLevelsOf(room: Room): PowerLevelsContent {
    return room.currentState.getStateEvents(EventType.RoomPowerLevels, "")?.getContent<PowerLevelsContent>() ?? {};
}

/**
 * A server's owners: its creators where they outrank everyone, and everyone at the owner level, which the roles never
 * give. They are the people Matrix itself puts in charge, so the roles start their trust from them.
 */
export function ownersOf(space: Room): Set<string> {
    const owners = creatorsOf(space);
    for (const [userId, level] of Object.entries(powerLevelsOf(space).users ?? {})) {
        if (typeof level === "number" && level >= OWNER_LEVEL) owners.add(userId);
    }
    return owners;
}

/**
 * Read a server's roles from its state. `changed` are role events to read in place of the ones in the state, to see
 * what the roles would become before writing them.
 */
export function readServerRoles(space: Room, changed: readonly RoleEventInput[] = []): ServerRoles {
    const replaced = new Set(changed.map(({ id }) => id));
    const roles: RoleEventInput[] = space.currentState
        .getStateEvents(ROLE_EVENT_TYPE)
        .filter((event) => !replaced.has(event.getStateKey()!))
        .map((event) => ({ id: event.getStateKey()!, content: event.getContent(), sender: event.getSender() }));
    roles.push(...changed);
    const grants: RoleGrantInput[] = [];
    for (const event of space.currentState.getStateEvents(ROLE_MEMBER_EVENT_TYPE)) {
        const key = parseRoleMemberStateKey(event.getStateKey() ?? "");
        if (key && holdsRole(event.getContent())) grants.push({ ...key, sender: event.getSender() });
    }
    const timeouts: TimeoutInput[] = [];
    for (const event of space.currentState.getStateEvents(TIMEOUT_EVENT_TYPE)) {
        const until = readTimeoutUntil(event.getContent());
        if (until !== undefined) timeouts.push({ userId: event.getStateKey()!, until, sender: event.getSender() });
    }
    return ServerRoles.from({ roles, grants, timeouts, owners: ownersOf(space) });
}

/** A channel's permission overrides, as far as whoever wrote them could grant them (see ServerRoles). */
export function channelOverwrites(room: Room, roles: ServerRoles): PermissionOverwrite[] {
    const event = room.currentState.getStateEvents(CHANNEL_PERMISSIONS_EVENT_TYPE, "");
    return roles.trustedOverwrites(readOverwrites(event?.getContent()), event?.getSender());
}

/**
 * Whether roles decide who may see a channel: it has overrides. A channel without them is left as it is, so a channel
 * whose overrides just haven't loaded is never opened up or closed by mistake.
 */
export function hasChannelOverwrites(room: Room): boolean {
    const content = room.currentState.getStateEvents(CHANNEL_PERMISSIONS_EVENT_TYPE, "")?.getContent();
    return !!content && Object.keys(content).length > 0;
}

/**
 * When the user's timeout in the server of a room ends, or undefined when they aren't timed out there. Shown where they
 * would otherwise write, so they know why they can't and until when.
 */
export function myTimeoutEnd(client: MatrixClient, room: Room): number | undefined {
    const space = serverOfRoom(client, room);
    if (!space) return undefined;
    return RoleStore.instance.rolesOf(space).timedOutUntil(client.getSafeUserId(), Date.now());
}

/**
 * Keeps every server's roles read and up to date, so the member list, the timeline and the profile can ask for a
 * member's colour or roles as often as they draw, at the cost of a map lookup.
 */
export class RoleStore extends TypedEventEmitter<RoleStoreEvent, EventHandlerMap> {
    private static internalInstance?: RoleStore;

    public static get instance(): RoleStore {
        RoleStore.internalInstance ??= new RoleStore();
        return RoleStore.internalInstance;
    }

    private client?: MatrixClient;
    private readonly cache = new Map<string, ServerRoles>();

    public constructor() {
        super();
        // Every visible name may listen; the default limit of ten would warn on any busy screen.
        this.setMaxListeners(0);
    }

    /** Follow a client's state. Safe to call again with the same client. */
    public watch(client: MatrixClient): void {
        if (this.client === client) return;
        this.client?.off(RoomStateEvent.Events, this.onStateEvent);
        this.cache.clear();
        this.client = client;
        client.on(RoomStateEvent.Events, this.onStateEvent);
    }

    /** Stop following the client. */
    public stop(): void {
        this.client?.off(RoomStateEvent.Events, this.onStateEvent);
        this.client = undefined;
        this.cache.clear();
    }

    /** A server's roles. */
    public rolesOf(space: Room): ServerRoles {
        let roles = this.cache.get(space.roomId);
        if (!roles) {
            roles = readServerRoles(space);
            this.cache.set(space.roomId, roles);
        }
        return roles;
    }

    /**
     * The server whose roles apply in a room, and its roles: the room itself when it is a server, otherwise the first
     * server the user is in that holds it. Undefined outside any server, such as in a direct message.
     */
    public rolesForRoom(client: MatrixClient, room: Room): { space: Room; roles: ServerRoles } | undefined {
        const space = serverOfRoom(client, room);
        return space ? { space, roles: this.rolesOf(space) } : undefined;
    }

    private onStateEvent = (event: MatrixEvent): void => {
        if (!ROLE_STATE.has(event.getType())) return;
        const roomId = event.getRoomId();
        if (!roomId || !this.cache.has(roomId)) {
            // Nothing was read yet, but listeners may hold an empty answer from before the state arrived.
            if (roomId && [ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE, TIMEOUT_EVENT_TYPE].includes(event.getType())) {
                this.emit(RoleStoreEvent.Changed, roomId);
            }
            return;
        }
        this.cache.delete(roomId);
        this.emit(RoleStoreEvent.Changed, roomId);
    };
}
