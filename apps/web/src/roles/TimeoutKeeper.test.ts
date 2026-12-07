/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { TimeoutKeeper } from "./TimeoutKeeper";
import { myTimeoutEnd, RoleStore } from "./RoleStore";
import { ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "./roleEvents";
import { setMemberTimeout } from "./applyRoles";

const OWNER = "@owner:test";
const MOD = "@mod:test";
const BOB = "@bob:test";
const SPACE = "!space:test";
const TEXT = "!text:test";

describe("timeouts", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let me: string;
    let nextId = 0;

    function set(roomId: string, type: string, content: object, key = "", sender = me): MatrixEvent {
        const event = new MatrixEvent({
            type,
            state_key: key,
            room_id: roomId,
            sender,
            content,
            event_id: `$${++nextId}`,
            origin_server_ts: Date.now(),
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
        for (const user of [OWNER, MOD, BOB]) set(roomId, EventType.RoomMember, { membership: "join" }, user, user);
        set(roomId, EventType.RoomPowerLevels, { users: { [OWNER]: 100 }, state_default: 50 }, "", OWNER);
        room.updateMyMembership("join");
    }

    const level = (roomId: string, userId: string): number =>
        rooms.get(roomId)!.currentState.getStateEvents(EventType.RoomPowerLevels, "")!.getContent().users?.[userId] ??
        0;
    const space = (): Room => rooms.get(SPACE)!;

    beforeEach(async () => {
        vi.useFakeTimers({ now: 1_000_000 });
        localStorage.clear();
        client = stubClient();
        me = OWNER;
        rooms = new Map();
        vi.spyOn(client, "getSafeUserId").mockImplementation(() => me);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        RoleStore.instance.watch(client);
        makeRoom(SPACE, true);
        makeRoom(TEXT, false);
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, TEXT, OWNER);
        vi.spyOn(client, "sendStateEvent").mockImplementation(async (roomId, type, content, key = "") => ({
            event_id: set(roomId, type, content as object, key).getId()!,
        }));
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "", position: 0, permissions: ["send_messages"] }, "everyone", OWNER);
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Mod", position: 1, permissions: ["timeout_members"] }, "mod", OWNER);
        set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `mod:${MOD}`, OWNER);
        // Bring the rooms in line with the roles before anything is timed out.
        await setMemberTimeout(client, space(), RoleStore.instance.rolesOf(space()), BOB, undefined);
    });

    afterEach(() => {
        TimeoutKeeper.instance.stop();
        RoleStore.instance.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("puts a timed-out member below everyone, tells them until when, and lifts it when it ends", async () => {
        TimeoutKeeper.instance.start(client);
        const until = Date.now() + 60_000;
        await setMemberTimeout(client, space(), RoleStore.instance.rolesOf(space()), BOB, until);
        expect(level(TEXT, BOB)).toBeLessThan(0);
        expect(myTimeoutEnd(client, rooms.get(TEXT)!)).toBeUndefined();
        me = BOB;
        expect(myTimeoutEnd(client, rooms.get(TEXT)!)).toBe(until);
        me = OWNER;

        await vi.advanceTimersByTimeAsync(59_000);
        expect(level(TEXT, BOB)).toBeLessThan(0);
        // Each app waits up to ten seconds more, so they don't all write at once.
        await vi.advanceTimersByTimeAsync(12_000);
        expect(level(TEXT, BOB)).toBe(0);
        me = BOB;
        expect(myTimeoutEnd(client, rooms.get(TEXT)!)).toBeUndefined();
    });

    it("lets a moderator who can't change levels record a timeout, for a role manager's app to carry out", async () => {
        me = MOD;
        await setMemberTimeout(client, space(), RoleStore.instance.rolesOf(space()), BOB, Date.now() + 60_000);
        // Matrix needs the power to change the room's levels, which Timeout Members doesn't give.
        expect(level(TEXT, BOB)).toBe(0);

        me = OWNER;
        TimeoutKeeper.instance.start(client);
        await vi.advanceTimersByTimeAsync(11_000);
        expect(level(TEXT, BOB)).toBeLessThan(0);
    });

    it("lifts a timeout that ended while nobody who may lift it was online", async () => {
        await setMemberTimeout(client, space(), RoleStore.instance.rolesOf(space()), BOB, Date.now() + 60_000);
        vi.setSystemTime(Date.now() + 3_600_000);
        expect(level(TEXT, BOB)).toBeLessThan(0);

        TimeoutKeeper.instance.start(client);
        await vi.advanceTimersByTimeAsync(11_000);
        expect(level(TEXT, BOB)).toBe(0);
    });

    it("leaves lifting to people who may time members out", async () => {
        await setMemberTimeout(client, space(), RoleStore.instance.rolesOf(space()), BOB, Date.now() + 60_000);
        const writes = vi.mocked(client.sendStateEvent).mock.calls.length;
        me = BOB;
        TimeoutKeeper.instance.start(client);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(vi.mocked(client.sendStateEvent).mock.calls.length).toBe(writes);
        expect(level(TEXT, BOB)).toBeLessThan(0);
    });

    it("lifts a timeout early when a moderator removes it", async () => {
        await setMemberTimeout(client, space(), RoleStore.instance.rolesOf(space()), BOB, Date.now() + 60_000);
        expect(level(TEXT, BOB)).toBeLessThan(0);
        await setMemberTimeout(client, space(), RoleStore.instance.rolesOf(space()), BOB, undefined);
        expect(level(TEXT, BOB)).toBe(0);
    });
});
