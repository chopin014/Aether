// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { RoleStore } from "./RoleStore";
import { CHANNEL_PERMISSIONS_EVENT_TYPE, ROLE_EVENT_TYPE } from "./roleEvents";
import { viewedAsPermissions, ViewAsRoleStore, ViewAsRoleStoreEvent } from "./ViewAsRoleStore";
import { SDKContextClass } from "../contexts/SDKContextClass";
import { UPDATE_SELECTED_SPACE } from "../stores/spaces";
import { getDesktopChannelSections, DESKTOP_TEXT_CHANNELS } from "../viewmodels/room-list/DesktopChannelSections";
import { CHATS_TAG } from "../stores/room-list-v3/section";
import SettingsStore from "../settings/SettingsStore";
import { SpaceLayoutStore } from "../stores/space-layout/SpaceLayoutStore";

const OWNER = "@owner:test";
const SPACE = "!space:test";
const GENERAL = "!general:test";
const STAFF = "!staff:test";
const NEWS = "!news:test";

describe("viewing a server as a role", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let nextId = 0;

    function set(roomId: string, type: string, content: object, key = ""): void {
        const event = new MatrixEvent({ type, state_key: key, room_id: roomId, sender: OWNER, content });
        event.event.event_id = `$${++nextId}`;
        const room = rooms.get(roomId)!;
        room.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, room.currentState, null);
    }

    function makeRoom(roomId: string, name: string, space = false): Room {
        const room = new Room(roomId, client, OWNER);
        rooms.set(roomId, room);
        set(roomId, EventType.RoomCreate, { room_version: "11", ...(space ? { type: "m.space" } : {}) });
        set(roomId, EventType.RoomMember, { membership: "join" }, OWNER);
        set(roomId, EventType.RoomName, { name });
        set(roomId, EventType.RoomPowerLevels, { users: { [OWNER]: 100 } });
        room.updateMyMembership("join");
        if (!space) set(SPACE, EventType.SpaceChild, { via: ["test"] }, roomId);
        return room;
    }

    const room = (id: string): Room => rooms.get(id)!;

    beforeEach(() => {
        client = stubClient();
        rooms = new Map();
        vi.spyOn(client, "getSafeUserId").mockReturnValue(OWNER);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        RoleStore.instance.watch(client);
        makeRoom(SPACE, "Gaming Hub", true);
        makeRoom(GENERAL, "general");
        makeRoom(STAFF, "staff");
        makeRoom(NEWS, "news");
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "", permissions: ["send_messages", "add_reactions"] }, "everyone");
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name: "Mods", position: 2, permissions: ["manage_messages"] }, "mods");
        // Only Mods see #staff, and nobody but owners may write in #news.
        set(STAFF, CHANNEL_PERMISSIONS_EVENT_TYPE, {
            v: 1,
            overwrites: [
                { type: "role", id: "everyone", deny: ["view_channel"] },
                { type: "role", id: "mods", allow: ["view_channel"] },
            ],
        });
        set(NEWS, CHANNEL_PERMISSIONS_EVENT_TYPE, {
            v: 1,
            overwrites: [{ type: "role", id: "everyone", deny: ["send_messages"] }],
        });
    });

    afterEach(() => {
        ViewAsRoleStore.instance.stop();
        RoleStore.instance.stop();
        vi.restoreAllMocks();
    });

    it("works out what the roles may do in each channel, ignoring that the user owns the server", () => {
        expect(viewedAsPermissions(client, room(STAFF))).toBeUndefined();

        const changed = vi.fn();
        ViewAsRoleStore.instance.on(ViewAsRoleStoreEvent.Changed, changed);
        ViewAsRoleStore.instance.start(SPACE, []);
        expect(changed).toHaveBeenCalledTimes(1);
        expect(viewedAsPermissions(client, room(STAFF))?.has("view_channel")).toBe(false);
        expect(viewedAsPermissions(client, room(NEWS))?.has("send_messages")).toBe(false);
        expect(viewedAsPermissions(client, room(GENERAL))?.has("send_messages")).toBe(true);
        expect(viewedAsPermissions(client, room(GENERAL))?.has("manage_messages")).toBe(false);

        ViewAsRoleStore.instance.start(SPACE, ["mods"]);
        expect(viewedAsPermissions(client, room(STAFF))?.has("view_channel")).toBe(true);
        expect(viewedAsPermissions(client, room(GENERAL))?.has("manage_messages")).toBe(true);

        ViewAsRoleStore.instance.stop();
        expect(viewedAsPermissions(client, room(STAFF))).toBeUndefined();
        expect(changed).toHaveBeenCalledTimes(3);
        ViewAsRoleStore.instance.off(ViewAsRoleStoreEvent.Changed, changed);
    });

    it("ends when the user goes to another server or Home", () => {
        ViewAsRoleStore.instance.start(SPACE, []);
        SDKContextClass.instance.spaceStore.emit(UPDATE_SELECTED_SPACE, SPACE);
        expect(ViewAsRoleStore.instance.rolesFor(SPACE)).toEqual([]);
        SDKContextClass.instance.spaceStore.emit(UPDATE_SELECTED_SPACE, "home");
        expect(ViewAsRoleStore.instance.current).toBeUndefined();
    });

    it("leaves the channels the roles can't see out of the channel list", () => {
        const getValue = SettingsStore.getValue.bind(SettingsStore);
        vi.spyOn(SettingsStore, "getValue").mockImplementation((name, ...args) =>
            name === "feature_desktop_shell" ? true : getValue(name, ...args),
        );
        SpaceLayoutStore.instance.watch(client);
        const textChannels = (): string[] | undefined =>
            getDesktopChannelSections({
                spaceId: SPACE,
                sections: [{ tag: CHATS_TAG, rooms: [room(GENERAL), room(STAFF), room(NEWS)] }],
            })
                .find((section) => section.tag === DESKTOP_TEXT_CHANNELS)
                ?.rooms.map((channel) => channel.roomId)
                .sort();

        expect(textChannels()).toEqual([GENERAL, NEWS, STAFF]);
        ViewAsRoleStore.instance.start(SPACE, []);
        expect(textChannels()).toEqual([GENERAL, NEWS]);
        ViewAsRoleStore.instance.start(SPACE, ["mods"]);
        expect(textChannels()).toEqual([GENERAL, NEWS, STAFF]);
    });
});
