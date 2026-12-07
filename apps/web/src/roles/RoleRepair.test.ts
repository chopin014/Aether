/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    ClientEvent,
    EventType,
    MatrixEvent,
    Room,
    RoomStateEvent,
    SyncState,
    type MatrixClient,
} from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { RoleRepair } from "./RoleRepair";
import { RoleStore } from "./RoleStore";
import { ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "./roleEvents";

const OWNER = "@owner:test";
const CO_OWNER = "@coowner:test";
const BOB = "@bob:test";
const SPACE = "!space:test";
const TEXT = "!text:test";

describe("RoleRepair", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let me: string;
    let nextId = 0;
    let levelWrites: string[];

    function set(roomId: string, type: string, content: object, key = "", sender = me): MatrixEvent {
        const event = new MatrixEvent({
            type,
            state_key: key,
            room_id: roomId,
            sender,
            content,
            event_id: `$${++nextId}`,
            origin_server_ts: nextId,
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
        for (const user of [OWNER, CO_OWNER, BOB])
            set(roomId, EventType.RoomMember, { membership: "join" }, user, user);
        const users = { [OWNER]: 100, [CO_OWNER]: 100 };
        set(roomId, EventType.RoomPowerLevels, { users, state_default: 50, kick: 50 }, "", OWNER);
        room.updateMyMembership("join");
    }

    /** Roles letting Bob kick, written by `sender`; the channel's levels don't follow them yet. */
    function writeRoles(sender: string): void {
        set(
            SPACE,
            ROLE_EVENT_TYPE,
            { v: 1, name: "", position: 0, permissions: ["send_messages"] },
            "everyone",
            sender,
        );
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Mod", position: 1, permissions: ["kick_members"] }, "mod", sender);
        set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `mod:${BOB}`, sender);
    }

    async function openApp(): Promise<void> {
        RoleRepair.instance.start(client);
        client.emit(ClientEvent.Sync, SyncState.Prepared, null);
        await vi.advanceTimersByTimeAsync(20_000);
    }

    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
        client = stubClient();
        me = OWNER;
        rooms = new Map();
        levelWrites = [];
        vi.spyOn(client, "getSafeUserId").mockImplementation(() => me);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        vi.spyOn(client, "isInitialSyncComplete").mockReturnValue(false);
        RoleStore.instance.watch(client);
        makeRoom(SPACE, true);
        makeRoom(TEXT, false);
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, TEXT, OWNER);
        vi.spyOn(client, "sendStateEvent").mockImplementation(async (roomId, type, content, key = "") => {
            if (type === EventType.RoomPowerLevels) levelWrites.push(roomId);
            return { event_id: set(roomId, type, content as object, key).getId()! };
        });
    });

    afterEach(() => {
        RoleRepair.instance.stop();
        RoleStore.instance.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("finishes applying the user's own last change once the app has settled", async () => {
        writeRoles(OWNER);
        RoleRepair.instance.start(client);
        client.emit(ClientEvent.Sync, SyncState.Prepared, null);
        await vi.advanceTimersByTimeAsync(1000);
        expect(levelWrites).toEqual([]);

        await vi.advanceTimersByTimeAsync(20_000);
        expect(levelWrites).toContain(TEXT);
    });

    it("leaves another manager's change for them to apply", async () => {
        writeRoles(OWNER);
        me = CO_OWNER;
        await openApp();
        expect(levelWrites).toEqual([]);
    });

    it("finishes an apply this device started and never finished, whoever changed the roles last", async () => {
        writeRoles(OWNER);
        me = CO_OWNER;
        localStorage.setItem("aether_roles_applying", JSON.stringify({ [CO_OWNER]: { [SPACE]: Date.now() } }));
        await openApp();
        expect(levelWrites).toContain(TEXT);
        expect(JSON.parse(localStorage.getItem("aether_roles_applying")!)).toEqual({});
    });

    it("looks at a server whose roles arrive late, and only once a session", async () => {
        await openApp();
        expect(levelWrites).toEqual([]);

        writeRoles(OWNER);
        await vi.advanceTimersByTimeAsync(0);
        expect(levelWrites.filter((id) => id === TEXT)).toHaveLength(1);

        // The channel falls behind again, but the server was already looked at this session.
        set(TEXT, EventType.RoomPowerLevels, { users: { [OWNER]: 100 }, state_default: 50, kick: 50 }, "", OWNER);
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Mod", position: 1, permissions: ["ban_members"] }, "mod", OWNER);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(levelWrites.filter((id) => id === TEXT)).toHaveLength(1);
    });
});
