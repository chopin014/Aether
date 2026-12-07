/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomEvent, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { ChannelAccessKeeper } from "./ChannelAccessKeeper";
import { RoleStore } from "./RoleStore";
import { CHANNEL_PERMISSIONS_EVENT_TYPE, ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "./roleEvents";
import { PRIVATE_JOIN_RULE_FIELD } from "./channelAccess";
import SettingsStore from "../settings/SettingsStore";

const OWNER = "@owner:test";
const BOB = "@bob:test";
const DAVE = "@dave:test";
const SPACE = "!space:test";
const TEXT = "!text:test";

describe("ChannelAccessKeeper", () => {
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
        for (const user of [OWNER, BOB]) set(roomId, EventType.RoomMember, { membership: "join" }, user, user);
        set(roomId, EventType.RoomPowerLevels, { users: { [OWNER]: 100 }, state_default: 50 }, "", OWNER);
        return room;
    }

    beforeEach(() => {
        vi.useFakeTimers();
        client = stubClient();
        me = OWNER;
        rooms = new Map();
        vi.spyOn(client, "getSafeUserId").mockImplementation(() => me);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        vi.spyOn(client, "isInitialSyncComplete").mockReturnValue(false);
        vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
        RoleStore.instance.watch(client);
        makeRoom(SPACE, true).updateMyMembership("join");
        makeRoom(TEXT, false);
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, TEXT, OWNER);
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Team", position: 1, permissions: [] }, "team", OWNER);
        set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `team:${DAVE}`, OWNER);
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
        set(TEXT, EventType.RoomJoinRules, { join_rule: "invite", [PRIVATE_JOIN_RULE_FIELD]: true }, "", OWNER);
        vi.spyOn(client, "invite").mockImplementation(async (roomId, userId) => {
            set(roomId, EventType.RoomMember, { membership: "invite" }, userId);
            return {};
        });
        vi.spyOn(client, "joinRoom").mockImplementation(async (roomId) => rooms.get(roomId)!);
    });

    afterEach(() => {
        ChannelAccessKeeper.instance.stop();
        RoleStore.instance.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe("in the app of someone who manages roles", () => {
        beforeEach(() => rooms.get(TEXT)!.updateMyMembership("join"));

        it("invites someone who joins the server and may view a private channel", async () => {
            ChannelAccessKeeper.instance.start(client);
            set(SPACE, EventType.RoomMember, { membership: "join" }, DAVE, DAVE);
            expect(client.invite).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(11_000);
            expect(client.invite).toHaveBeenCalledWith(TEXT, DAVE);
        });

        it("leaves it to people who manage roles", async () => {
            me = BOB;
            ChannelAccessKeeper.instance.start(client);
            set(SPACE, EventType.RoomMember, { membership: "join" }, DAVE, DAVE);
            await vi.advanceTimersByTimeAsync(11_000);
            expect(client.invite).not.toHaveBeenCalled();
        });
    });

    describe("in the app of the member let in", () => {
        beforeEach(() => {
            me = DAVE;
            set(SPACE, EventType.RoomMember, { membership: "join" }, DAVE, DAVE);
        });

        const invite = (sender: string): void => {
            const room = rooms.get(TEXT)!;
            set(TEXT, EventType.RoomMember, { membership: "invite" }, DAVE, sender);
            room.updateMyMembership("invite");
            client.emit(RoomEvent.MyMembership, room, "invite", undefined);
        };

        it("accepts an invite to a channel of their server from someone who manages its roles", async () => {
            ChannelAccessKeeper.instance.start(client);
            invite(OWNER);
            await vi.advanceTimersByTimeAsync(0);
            expect(client.joinRoom).toHaveBeenCalledWith(TEXT, { viaServers: ["test"] });
        });

        it("leaves an invite from anyone else for the member to decide on", async () => {
            ChannelAccessKeeper.instance.start(client);
            invite(BOB);
            await vi.advanceTimersByTimeAsync(0);
            expect(client.joinRoom).not.toHaveBeenCalled();
        });

        it("accepts invites that arrived while the app was closed", async () => {
            invite(OWNER);
            vi.mocked(client.isInitialSyncComplete).mockReturnValue(true);
            ChannelAccessKeeper.instance.start(client);
            await vi.advanceTimersByTimeAsync(0);
            expect(client.joinRoom).toHaveBeenCalledTimes(1);
        });
    });
});
