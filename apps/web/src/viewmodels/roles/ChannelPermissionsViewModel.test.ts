/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { ChannelPermissionsViewModel } from "./ChannelPermissionsViewModel";
import { RoleStore } from "../../roles/RoleStore";
import { applyServerRoles } from "../../roles/applyRoles";
import { CHANNEL_PERMISSIONS_EVENT_TYPE, ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "../../roles/roleEvents";

const OWNER = "@owner:test";
const MOD = "@mod:test";
const BOB = "@bob:test";
const CAROL = "@carol:test";
const SPACE = "!space:test";
const TEXT = "!text:test";

describe("ChannelPermissionsViewModel", () => {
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
        });
        const room = rooms.get(roomId)!;
        room.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, room.currentState, null);
        return event;
    }

    function makeRoom(roomId: string, space: boolean): Room {
        const room = new Room(roomId, client, me);
        rooms.set(roomId, room);
        set(roomId, EventType.RoomCreate, { room_version: "11", ...(space ? { type: "m.space" } : {}) }, "", OWNER);
        for (const user of [OWNER, MOD, BOB, CAROL]) {
            set(roomId, EventType.RoomMember, { membership: "join", displayname: user.slice(1, -5) }, user, user);
        }
        set(roomId, EventType.RoomPowerLevels, { users: { [OWNER]: 100 }, state_default: 50, kick: 50 }, "", OWNER);
        room.updateMyMembership("join");
        return room;
    }

    const create = (): ChannelPermissionsViewModel =>
        new ChannelPermissionsViewModel({ client, space: rooms.get(SPACE)!, room: rooms.get(TEXT)! });
    const membership = (userId: string): string | undefined =>
        rooms.get(TEXT)!.currentState.getStateEvents(EventType.RoomMember, userId)?.getContent().membership;
    const savedOverwrites = (): unknown =>
        rooms.get(TEXT)!.currentState.getStateEvents(CHANNEL_PERMISSIONS_EVENT_TYPE, "")?.getContent().overwrites;
    const valueOf = (vm: ChannelPermissionsViewModel, permission: string): string | undefined =>
        vm
            .getSnapshot()
            .groups.flatMap((group) => group.permissions)
            .find((p) => p.id === permission)?.value;

    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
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
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "", position: 0, permissions: ["send_messages"] }, "everyone", OWNER);
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Mod", position: 2, permissions: ["manage_roles"] }, "mod", OWNER);
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Raiders", position: 1, permissions: [] }, "raiders", OWNER);
        set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `mod:${MOD}`, OWNER);
        set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `raiders:${BOB}`, OWNER);
        vi.spyOn(client, "sendStateEvent").mockImplementation(async (roomId, type, content, key = "") => ({
            event_id: set(roomId, type, content as object, key).getId()!,
        }));
        vi.spyOn(client, "kick").mockImplementation(async (roomId, userId) => {
            set(roomId, EventType.RoomMember, { membership: "leave" }, userId);
            return {};
        });
        vi.spyOn(client, "invite").mockImplementation(async (roomId, userId) => {
            set(roomId, EventType.RoomMember, { membership: "invite" }, userId);
            return {};
        });
    });

    afterEach(() => {
        RoleStore.instance.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("makes the channel private to a chosen role, then saves and takes everyone else out", async () => {
        const vm = create();
        expect(vm.getSnapshot()).toMatchObject({ isPrivate: false, dirty: false, lockedReason: undefined });

        vm.setPrivate(true);
        vm.openPicker("access");
        expect(vm.getSnapshot().picker?.results.map((r) => r.name)).toEqual(
            expect.arrayContaining(["Mod", "Raiders", "bob"]),
        );
        vm.setPickerQuery("raid");
        expect(vm.getSnapshot().picker?.results.map((r) => r.key)).toEqual(["role:raiders"]);
        vm.pick("role:raiders");
        expect(vm.getSnapshot()).toMatchObject({ isPrivate: true, dirty: true, picker: undefined });
        expect(vm.getSnapshot().access.map((item) => item.name)).toEqual(["Raiders"]);

        vm.save();
        await vi.waitFor(() => expect(vm.getSnapshot().status.progress).toBeUndefined());
        await vi.waitFor(() => expect(vm.getSnapshot().saving).toBe(false));
        expect(savedOverwrites()).toEqual([
            { type: "role", id: "everyone", allow: [], deny: ["view_channel"] },
            { type: "role", id: "raiders", allow: ["view_channel"], deny: [] },
        ]);
        expect(vm.getSnapshot().dirty).toBe(false);
        expect(membership(BOB)).toBe("join");
        expect(membership(CAROL)).toBe("leave");
        expect(membership(MOD)).toBe("leave");
        expect(rooms.get(TEXT)!.currentState.getStateEvents(EventType.RoomJoinRules, "")?.getContent().join_rule).toBe(
            "invite",
        );
    });

    it("switches a role's override three ways in this channel only", () => {
        const vm = create();
        vm.openPicker("override");
        vm.pick("role:raiders");
        expect(vm.getSnapshot().selectedKey).toBe("role:raiders");
        expect(valueOf(vm, "send_messages")).toBe("inherit");
        vm.setOverride("send_messages", "deny");
        expect(valueOf(vm, "send_messages")).toBe("deny");
        vm.setOverride("send_messages", "allow");
        expect(valueOf(vm, "send_messages")).toBe("allow");
        // Text channels leave out voice permissions; server-wide ones such as banning can't be overridden at all.
        const ids = vm.getSnapshot().groups.flatMap((group) => group.permissions.map((p) => p.id));
        expect(ids).toContain("view_channel");
        expect(ids).not.toContain("connect");
        expect(ids).not.toContain("ban_members");

        vm.removeOverride("role:raiders");
        expect(vm.getSnapshot().selectedKey).toBe("role:everyone");
        expect(vm.getSnapshot().dirty).toBe(false);
    });

    it("keeps a manager who makes a channel private able to see it, and from locking themselves out", async () => {
        await applyServerRoles(client, rooms.get(SPACE)!);
        me = MOD;
        const vm = create();
        expect(vm.getSnapshot().lockedReason).toBeUndefined();
        vm.setPrivate(true);
        expect(vm.getSnapshot().access).toEqual([expect.objectContaining({ key: `member:${MOD}`, removable: false })]);
        vm.removeAccess(`member:${MOD}`);
        expect(vm.getSnapshot().access).toHaveLength(1);
        // A manager can only override what they may do here themselves.
        const manage = vm
            .getSnapshot()
            .groups.flatMap((g) => g.permissions)
            .find((p) => p.id === "manage_messages");
        expect(manage?.lockedReason).toMatch(/only grant or remove permissions you have/);
        vm.setOverride("manage_messages", "allow");
        expect(valueOf(vm, "manage_messages")).toBe("inherit");
    });

    it("won't save over what an owner allowed that the user can't grant themselves", async () => {
        set(
            TEXT,
            CHANNEL_PERMISSIONS_EVENT_TYPE,
            { v: 1, overwrites: [{ type: "role", id: "raiders", allow: ["manage_messages"] }] },
            "",
            OWNER,
        );
        await applyServerRoles(client, rooms.get(SPACE)!);
        me = MOD;
        const vm = create();
        vm.setPrivate(true);
        vm.save();
        expect(vm.getSnapshot().saveError).toMatch(/Saving would take them away/);
        const writes = vi.mocked(client.sendStateEvent).mock.calls.map(([, type]) => type);
        expect(writes).not.toContain(CHANNEL_PERMISSIONS_EVENT_TYPE);
        expect(vm.getSnapshot()).toMatchObject({ dirty: true, saving: false });
    });

    it("lets someone without Manage Roles look but not change anything", () => {
        me = BOB;
        const vm = create();
        expect(vm.getSnapshot().lockedReason).toMatch(/Manage Roles permission in this channel/);
        me = MOD;
        // The roles allow it, but until they reach the channel the homeserver would refuse.
        expect(create().getSnapshot().lockedReason).toMatch(/haven't been applied to this channel yet/);
        me = BOB;
        vm.setPrivate(true);
        vm.openPicker("access");
        expect(vm.getSnapshot()).toMatchObject({ isPrivate: false, dirty: false, picker: undefined });
    });

    it("follows changes someone else saves while nothing is being edited", () => {
        const vm = create();
        set(
            TEXT,
            CHANNEL_PERMISSIONS_EVENT_TYPE,
            { v: 1, overwrites: [{ type: "role", id: "everyone", deny: ["view_channel"] }] },
            "",
            OWNER,
        );
        expect(vm.getSnapshot()).toMatchObject({ isPrivate: true, dirty: false });
    });

    it("stays open with the changes when the homeserver refuses them", async () => {
        vi.mocked(client.sendStateEvent).mockRejectedValue(new Error("refused"));
        const vm = create();
        vm.setPrivate(true);
        vm.save();
        await vi.waitFor(() => expect(vm.getSnapshot().saving).toBe(false));
        expect(vm.getSnapshot()).toMatchObject({ dirty: true, saveError: expect.stringMatching(/Couldn't save/) });
    });
});
