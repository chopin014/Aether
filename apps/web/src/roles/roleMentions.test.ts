/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    EventType,
    MatrixEvent,
    Room,
    RoomStateEvent,
    type IContent,
    type MatrixClient,
} from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { RoleStore } from "./RoleStore";
import { CHANNEL_PERMISSIONS_EVENT_TYPE, ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "./roleEvents";
import {
    MAX_ROLE_MENTION_USERS,
    mentionableRoles,
    mentionedRole,
    roleMentionHtml,
    roleMentionTargets,
} from "./roleMentions";
import EditorModel from "../editor/model";
import { PartCreator } from "../editor/parts";
import { attachMentions } from "../utils/messages";

const OWNER = "@owner:test";
const MOD = "@mod:test";
const BOB = "@bob:test";
const CAROL = "@carol:test";
const DAVE = "@dave:test";
const SPACE = "!space:test";
const TEXT = "!text:test";

describe("role mentions", () => {
    let client: MatrixClient;
    let rooms: Map<string, Room>;
    let nextId = 0;

    function set(roomId: string, type: string, content: object, key = "", sender = OWNER): void {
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
    }

    function makeRoom(roomId: string, space: boolean, members: string[]): Room {
        const room = new Room(roomId, client, OWNER);
        rooms.set(roomId, room);
        set(roomId, EventType.RoomCreate, { room_version: "11", ...(space ? { type: "m.space" } : {}) });
        for (const user of members) set(roomId, EventType.RoomMember, { membership: "join" }, user, user);
        set(roomId, EventType.RoomPowerLevels, { users: { [OWNER]: 100 } });
        room.updateMyMembership("join");
        return room;
    }

    const role = (id: string, name: string, extra: object = {}): void =>
        set(SPACE, ROLE_EVENT_TYPE, { v: 1, name, position: 1, permissions: [], ...extra }, id);
    const grant = (id: string, userId: string): void => set(SPACE, ROLE_MEMBER_EVENT_TYPE, { v: 1 }, `${id}:${userId}`);
    const text = (): Room => rooms.get(TEXT)!;

    /** The mentions a message holding just a mention of a role gets, sent by someone. */
    function mentionsOf(roleId: string, sender: string): IContent["m.mentions"] {
        const pc = new PartCreator(text(), client);
        const content: IContent = {};
        attachMentions(sender, content, new EditorModel([pc.rolePill(roleId, "@gone")], pc), undefined);
        return content["m.mentions"];
    }

    beforeEach(() => {
        client = stubClient();
        rooms = new Map();
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id ? (rooms.get(id) ?? null) : null));
        vi.spyOn(client, "getRooms").mockImplementation(() => [...rooms.values()]);
        RoleStore.instance.watch(client);
        makeRoom(SPACE, true, [OWNER, MOD, BOB, CAROL, DAVE]);
        // Dave is in the server but not in the channel.
        makeRoom(TEXT, false, [OWNER, MOD, BOB, CAROL]);
        set(SPACE, EventType.SpaceChild, { via: ["test"] }, TEXT);
        role("mods", "Mods", { position: 3, permissions: ["mention_everyone"], colours: { primary: "#ff0000" } });
        role("raid", "Raid Team", { position: 2, mentionable: true });
        role("quiet", "Quiet", { position: 1 });
        grant("mods", MOD);
        for (const user of [BOB, CAROL, DAVE]) grant("raid", user);
        grant("quiet", CAROL);
    });

    afterEach(() => {
        RoleStore.instance.stop();
        vi.restoreAllMocks();
    });

    it("notifies a mentionable role's members in the channel, apart from the sender", () => {
        expect(roleMentionTargets(client, text(), "raid", BOB)).toEqual([CAROL]);
        expect(mentionsOf("raid", BOB)).toEqual({ user_ids: [CAROL] });
        // Someone invited to the channel is notified too.
        set(TEXT, EventType.RoomMember, { membership: "invite" }, DAVE);
        expect(roleMentionTargets(client, text(), "raid", OWNER)).toEqual([BOB, CAROL, DAVE]);
    });

    it("only lets people who may mention everyone notify a role that isn't mentionable", () => {
        expect(roleMentionTargets(client, text(), "quiet", BOB)).toEqual([]);
        expect(mentionsOf("quiet", BOB)).toEqual({});
        expect(roleMentionTargets(client, text(), "quiet", MOD)).toEqual([CAROL]);
        expect(mentionableRoles(client, text(), BOB).map(({ role }) => role.id)).toEqual(["raid"]);
        expect(mentionableRoles(client, text(), MOD)).toEqual([
            expect.objectContaining({ role: expect.objectContaining({ id: "mods" }), notifies: 0 }),
            expect.objectContaining({ role: expect.objectContaining({ id: "raid" }), notifies: 2 }),
            expect.objectContaining({ role: expect.objectContaining({ id: "quiet" }), notifies: 1 }),
        ]);
        // A channel can take Mention Everyone away.
        set(TEXT, CHANNEL_PERMISSIONS_EVENT_TYPE, {
            v: 1,
            overwrites: [{ type: "role", id: "mods", deny: ["mention_everyone"] }],
        });
        expect(roleMentionTargets(client, text(), "quiet", MOD)).toEqual([]);
    });

    it("keeps a big role's mention under the homeserver's event size limit", () => {
        const crowd = Array.from({ length: MAX_ROLE_MENTION_USERS + 20 }, (_, i) => `@user${i}:test`);
        for (const user of crowd) {
            set(TEXT, EventType.RoomMember, { membership: "join" }, user, user);
            grant("raid", user);
        }
        expect(mentionsOf("raid", OWNER)?.user_ids).toHaveLength(MAX_ROLE_MENTION_USERS);
    });

    it("draws a mention of a deleted role, or of everyone, as the text it was sent with", () => {
        expect(mentionedRole(client, text(), "mods")?.name).toBe("Mods");
        set(SPACE, ROLE_EVENT_TYPE, {}, "mods");
        expect(mentionedRole(client, text(), "mods")).toBeUndefined();
        expect(mentionedRole(client, text(), "everyone")).toBeUndefined();
        const pc = new PartCreator(text(), client);
        expect(pc.rolePill("mods", "@Mods").text).toBe("@Mods");
        expect(pc.rolePill("raid", "@old name").text).toBe("@Raid Team");
    });

    it("writes the role's ID and escapes its name in HTML", () => {
        expect(roleMentionHtml("raid", "@<b>&")).toBe('<span data-aether-role="raid">@&lt;b&gt;&amp;</span>');
        expect(() => roleMentionHtml('x" onclick="y', "@x")).toThrow();
    });
});
