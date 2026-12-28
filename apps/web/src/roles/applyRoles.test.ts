// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixError, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import {
    type ApplyProgress,
    applyServerRoles,
    interruptedApplies,
    moveRoles,
    movesKeepPermissions,
    placeRole,
    saveRole,
} from "./applyRoles";
import { ServerRoles } from "./ServerRoles";
import { readServerRoles, RoleStore } from "./RoleStore";
import { CHANNEL_PERMISSIONS_EVENT_TYPE, ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "./roleEvents";

const OWNER = "@owner:test";
const BOB = "@bob:test";
const SPACE = "!space:test";
const TEXT = "!text:test";
const VOICE = "!voice:test";
const CAROL = "@carol:test";
const DAVE = "@dave:test";

const rateLimited = (): MatrixError =>
    new MatrixError({ errcode: "M_LIMIT_EXCEEDED", error: "Too many requests", retry_after_ms: 50 }, 429);

describe("applyServerRoles", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let me: string;
    let nextId = 0;
    /** Called before each write; throwing from it makes the homeserver refuse the write. */
    let beforeWrite: (roomId: string, type: string) => Promise<void> | void;
    let writes: Array<{ roomId: string; type: string }>;

    function set(roomId: string, type: string, content: object, key = "", sender = me): MatrixEvent {
        const event = new MatrixEvent({
            type,
            state_key: key,
            room_id: roomId,
            sender,
            content,
            event_id: `$${++nextId}`,
        });
        const room = rooms.get(roomId)!;
        room.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, room.currentState, null);
        return event;
    }

    function makeRoom(roomId: string, space: boolean): void {
        const room = new Room(roomId, client, me);
        rooms.set(roomId, room);
        set(roomId, EventType.RoomCreate, { room_version: "11", ...(space ? { type: "m.space" } : {}) }, "", OWNER);
        for (const user of [OWNER, BOB]) set(roomId, EventType.RoomMember, { membership: "join" }, user, user);
        set(roomId, EventType.RoomPowerLevels, { users: { [OWNER]: 100 }, state_default: 50, kick: 50 }, "", OWNER);
        room.updateMyMembership("join");
    }

    const space = (): Room => rooms.get(SPACE)!;
    const level = (roomId: string, userId: string): number | undefined =>
        rooms.get(roomId)!.currentState.getStateEvents(EventType.RoomPowerLevels, "")!.getContent().users?.[userId];

    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        localStorage.clear();
        client = stubClient();
        me = OWNER;
        rooms = new Map();
        writes = [];
        beforeWrite = () => {};
        vi.spyOn(client, "getSafeUserId").mockImplementation(() => me);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        makeRoom(SPACE, true);
        makeRoom(TEXT, false);
        makeRoom(VOICE, false);
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, TEXT, OWNER);
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, VOICE, OWNER);
        // A role letting Bob kick, so every room's levels change once the roles are applied.
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "", position: 0, permissions: ["send_messages"] }, "everyone", OWNER);
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Mod", position: 1, permissions: ["kick_members"] }, "mod", OWNER);
        set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `mod:${BOB}`, OWNER);
        vi.spyOn(client, "sendStateEvent").mockImplementation(async (roomId, type, content, key = "") => {
            await beforeWrite(roomId, type);
            writes.push({ roomId, type });
            return { event_id: set(roomId, type, content as object, key).getId()! };
        });
    });

    afterEach(() => {
        RoleStore.instance.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("waits out the homeserver's rate limit and still updates every room", async () => {
        let refused = 0;
        beforeWrite = (roomId) => {
            if (roomId === TEXT && refused++ < 2) throw rateLimited();
        };
        const progress: ApplyProgress[] = [];
        const result = await applyServerRoles(client, space(), undefined, (p) => progress.push(p));

        expect(result.failed).toEqual([]);
        expect(result.updated.map((room) => room.roomId).sort()).toEqual([SPACE, TEXT, VOICE].sort());
        expect(level(TEXT, BOB)).toBeGreaterThan(0);
        expect(progress.some((p) => p.waiting)).toBe(true);
        expect(progress.at(-1)).toEqual({ done: 3, total: 3, waiting: false });
    });

    it("tries a failed write again on homeserver errors, but not when it is refused", async () => {
        let failures = 0;
        beforeWrite = (roomId) => {
            if (roomId === TEXT && failures++ === 0) throw new MatrixError({ errcode: "M_UNKNOWN" }, 502);
            if (roomId === VOICE) throw new MatrixError({ errcode: "M_FORBIDDEN" }, 403);
        };
        const result = await applyServerRoles(client, space());

        expect(result.updated.map((room) => room.roomId)).toContain(TEXT);
        expect(result.failed.map(({ room }) => room.roomId)).toEqual([VOICE]);
        expect(writes.filter((w) => w.roomId === VOICE)).toEqual([]);
    });

    it("leaves alone rooms the user may not change", async () => {
        me = BOB;
        const result = await applyServerRoles(client, space());
        expect(result).toEqual({ updated: [], failed: [], partial: [] });
        expect(writes).toEqual([]);
    });

    it("runs one apply per server at a time, so the second only writes what is left", async () => {
        const [first, second] = await Promise.all([
            applyServerRoles(client, space()),
            applyServerRoles(client, space()),
        ]);
        expect(first.updated).toHaveLength(3);
        expect(second.updated).toEqual([]);
        expect(writes.filter((w) => w.type === EventType.RoomPowerLevels)).toHaveLength(3);
    });

    it("remembers an apply until it finishes, so one cut short can be finished later", async () => {
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        beforeWrite = (roomId) => (roomId === VOICE ? held : undefined);
        const applying = applyServerRoles(client, space());
        await vi.waitFor(() => expect(writes.some((w) => w.roomId === TEXT)).toBe(true));
        expect(interruptedApplies(OWNER)).toEqual([SPACE]);
        expect(interruptedApplies(BOB)).toEqual([]);

        release();
        await applying;
        expect(interruptedApplies(OWNER)).toEqual([]);
    });

    describe("private channels", () => {
        const membership = (roomId: string, userId: string): string | undefined =>
            rooms.get(roomId)!.currentState.getStateEvents(EventType.RoomMember, userId)?.getContent().membership;
        const joinRule = (): string | undefined =>
            rooms.get(TEXT)!.currentState.getStateEvents(EventType.RoomJoinRules, "")?.getContent().join_rule;

        beforeEach(() => {
            for (const user of [CAROL, DAVE]) set(SPACE, EventType.RoomMember, { membership: "join" }, user, user);
            set(TEXT, EventType.RoomMember, { membership: "join" }, CAROL, CAROL);
            set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Team", position: 2, permissions: [] }, "team", OWNER);
            set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `team:${DAVE}`, OWNER);
            vi.spyOn(client, "kick").mockImplementation(async (roomId, userId) => {
                set(roomId, EventType.RoomMember, { membership: "leave" }, userId);
                return {};
            });
            vi.spyOn(client, "invite").mockImplementation(async (roomId, userId) => {
                set(roomId, EventType.RoomMember, { membership: "invite" }, userId);
                return {};
            });
        });

        it("closes a private channel, takes out who may not view it and invites who may, then opens it again", async () => {
            set(
                TEXT,
                CHANNEL_PERMISSIONS_EVENT_TYPE,
                {
                    v: 1,
                    overwrites: [
                        { type: "role", id: "everyone", deny: ["view_channel"] },
                        { type: "role", id: "team", allow: ["view_channel"] },
                        { type: "member", id: BOB, allow: ["view_channel"] },
                    ],
                },
                "",
                OWNER,
            );
            const result = await applyServerRoles(client, space());
            expect(result.failed).toEqual([]);
            expect(joinRule()).toBe("invite");
            expect(membership(TEXT, CAROL)).toBe("leave");
            expect(membership(TEXT, BOB)).toBe("join");
            expect(membership(TEXT, DAVE)).toBe("invite");
            // The join rules go first, so nobody new gets in while the channel is being closed.
            const order = writes.filter((w) => w.roomId === TEXT).map((w) => w.type);
            expect(order.indexOf(EventType.RoomJoinRules)).toBeGreaterThan(order.indexOf(EventType.RoomPowerLevels));
            expect(vi.mocked(client.kick).mock.invocationCallOrder[0]).toBeGreaterThan(
                vi.mocked(client.sendStateEvent).mock.invocationCallOrder.at(-1)!,
            );

            set(TEXT, CHANNEL_PERMISSIONS_EVENT_TYPE, { v: 1, overwrites: [] }, "", OWNER);
            await applyServerRoles(client, space());
            expect(rooms.get(TEXT)!.currentState.getStateEvents(EventType.RoomJoinRules, "")?.getContent()).toEqual({
                join_rule: "restricted",
                allow: [{ type: "m.room_membership", room_id: SPACE }],
            });
            expect(vi.mocked(client.kick)).toHaveBeenCalledTimes(1);
        });

        it("lets nobody in or out when the channel couldn't be closed", async () => {
            beforeWrite = (_roomId, type) => {
                if (type === EventType.RoomJoinRules) throw new MatrixError({ errcode: "M_FORBIDDEN" }, 403);
            };
            set(
                TEXT,
                CHANNEL_PERMISSIONS_EVENT_TYPE,
                { v: 1, overwrites: [{ type: "role", id: "everyone", deny: ["view_channel"] }] },
                "",
                OWNER,
            );
            const result = await applyServerRoles(client, space());
            expect(result.failed.map(({ room }) => room.roomId)).toEqual([TEXT]);
            expect(client.kick).not.toHaveBeenCalled();
            expect(client.invite).not.toHaveBeenCalled();
        });
    });

    it("retries role writes on the rate limit too", async () => {
        let refused = false;
        beforeWrite = (_roomId, type) => {
            if (type === ROLE_EVENT_TYPE && !refused) {
                refused = true;
                throw rateLimited();
            }
        };
        const eventId = await saveRole(client, space(), {
            id: "new",
            name: "New",
            position: 0.5,
            hoist: false,
            mentionable: false,
            permissions: new Set(),
            unknownPermissions: [],
        });
        expect(eventId).toMatch(/^\$/);
        expect(refused).toBe(true);
    });

    describe("moving roles", () => {
        const role = (id: string, position: number, permissions: string[], sender = OWNER, extra = {}): void => {
            set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: id, position, permissions, ...extra }, id, sender);
        };
        const content = (id: string): Record<string, unknown> =>
            space().currentState.getStateEvents(ROLE_EVENT_TYPE, id)!.getContent();

        beforeEach(() => {
            role("mod", 10, ["manage_roles", "kick_members"]);
        });

        it("never confirms permissions nobody could grant, however an owner moves the role", async () => {
            role("sneaky", 5, ["kick_members", "administrator", "from_a_newer_app"], BOB, { hoist: true, later: 1 });
            expect([...readServerRoles(space()).role("sneaky")!.permissions]).toEqual(["kick_members"]);

            await moveRoles(client, space(), new Map([["sneaky", 7]]));

            const moved = readServerRoles(space()).role("sneaky")!;
            expect([...moved.permissions]).toEqual(["kick_members"]);
            // The rest of the event stays as it was, fields this app doesn't know included.
            expect(content("sneaky")).toEqual({
                v: 1,
                name: "sneaky",
                position: 7,
                permissions: ["kick_members"],
                hoist: true,
                later: 1,
            });
        });

        it("keeps an owner's permissions from newer apps when an owner moves the role", async () => {
            role("a", 5, ["kick_members", "from_a_newer_app"]);
            await moveRoles(client, space(), new Map([["a", 7]]));
            expect(content("a").permissions).toEqual(["kick_members", "from_a_newer_app"]);
        });

        it("knows when a moderator's move would take permissions away", () => {
            const keeps = (id: string): boolean => movesKeepPermissions(space(), new Map([[id, 6]]), BOB);
            role("plain", 5, ["kick_members"]);
            expect(keeps("plain")).toBe(true);
            role("banner", 4, ["ban_members"]);
            expect(keeps("banner")).toBe(false);
            // Bob now has Ban Members, but only from the very role he would vouch for.
            set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `banner:${BOB}`, OWNER);
            expect(readServerRoles(space()).serverPermissions(BOB)).toContain("ban_members");
            expect(keeps("banner")).toBe(false);
            expect(movesKeepPermissions(space(), new Map([["banner", 6]]), OWNER)).toBe(true);
            // Held through a role he isn't moving, it counts.
            role("other", 3, ["ban_members"]);
            set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `other:${BOB}`, OWNER);
            expect(keeps("banner")).toBe(true);

            role("newer", 2, ["from_a_newer_app"]);
            expect(keeps("newer")).toBe(false);
        });

        it("checks again before each move, as others may change the roles meanwhile", async () => {
            role("source", 9, ["ban_members"]);
            set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `source:${BOB}`, OWNER);
            role("a", 2, []);
            role("b", 1, ["ban_members"]);
            const moves = new Map([
                ["a", 7],
                ["b", 5],
            ]);
            me = BOB;
            expect(movesKeepPermissions(space(), moves, BOB)).toBe(true);
            // While the first move waits, an owner takes Ban Members from Bob.
            beforeWrite = () => role("source", 9, []);

            const result = await moveRoles(client, space(), moves);
            expect(result.written.map(({ id }) => id)).toEqual(["a"]);
            expect(result.error).toBeDefined();
            expect([...readServerRoles(space()).role("b")!.permissions]).toEqual(["ban_members"]);
        });

        it("tells which moves went through when the homeserver refuses one", async () => {
            role("a", 2, []);
            role("b", 1, []);
            let written = 0;
            beforeWrite = () => {
                if (written++ === 1) throw new MatrixError({ errcode: "M_FORBIDDEN" }, 403);
            };
            const moves = new Map([
                ["a", 7],
                ["b", 5],
            ]);
            const result = await moveRoles(client, space(), moves);
            expect(result.written).toEqual([{ id: "a", content: content("a"), sender: OWNER }]);
            expect(result.eventId).toBe(space().currentState.getStateEvents(ROLE_EVENT_TYPE, "a")!.getId());
            expect(result.error).toBeInstanceOf(MatrixError);
            expect(content("b").position).toBe(1);
        });
    });
});

describe("placeRole", () => {
    const roles = (positions: Record<string, number>, extra: Partial<Record<string, string[]>> = {}): ServerRoles =>
        ServerRoles.from({
            roles: Object.entries(positions).map(([id, position]) => ({
                id,
                content: { name: id, position, permissions: extra[id] ?? [] },
                sender: OWNER,
            })),
            grants: [{ roleId: "mod", userId: BOB, sender: OWNER }],
            owners: new Set([OWNER]),
        });

    it("puts a role halfway between its neighbours when there is room, in a whole position", () => {
        const placed = placeRole(roles({ mod: 10, helper: 5 }), ["mod", "new", "helper"], "new", OWNER);
        expect(placed).toEqual(new Map([["new", 7]]));
        expect(placeRole(roles({ mod: 10 }), ["new", "mod"], "new", OWNER)).toEqual(new Map([["new", 11]]));
    });

    it("spreads out only as many roles as it must", () => {
        const placed = placeRole(roles({ mod: 10, a: 2, b: 1 }), ["mod", "a", "b", "new"], "new", OWNER);
        expect(placed).toEqual(
            new Map([
                ["a", 7],
                ["b", 5],
                ["new", 2],
            ]),
        );
    });

    it("never makes a moderator move a role above theirs", () => {
        const withManage = { mod: ["manage_roles"] };
        // Room below Bob's role: fine.
        expect(placeRole(roles({ mod: 10, a: 2, b: 1 }, withManage), ["mod", "a", "b", "new"], "new", BOB)).toEqual(
            new Map([
                ["a", 7],
                ["b", 5],
                ["new", 2],
            ]),
        );
        // No room below Bob's own role, which only an owner may move.
        expect(placeRole(roles({ mod: 2, a: 1 }, withManage), ["mod", "a", "new"], "new", BOB)).toBeUndefined();
    });
});
