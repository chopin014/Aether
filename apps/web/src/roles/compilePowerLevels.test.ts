/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { compileRoom, type CompileRoomInput, samePowerLevels } from "./compilePowerLevels";
import { ServerRoles, type RoleEventInput, type RoleGrantInput } from "./ServerRoles";
import { type PermissionOverwrite } from "./roleEvents";

const OWNER = "@owner:example.org";
const ADMIN = "@admin:example.org";
const MOD = "@mod:example.org";
const HELPER = "@helper:example.org";
const MUTED = "@muted:example.org";
const ALICE = "@alice:example.org";

const role = (id: string, position: number, permissions: string[]): RoleEventInput => ({
    id,
    sender: OWNER,
    content: { name: id, position, permissions },
});
const grant = (roleId: string, userId: string): RoleGrantInput => ({ roleId, userId, sender: OWNER });

const community = ServerRoles.from({
    owners: new Set([OWNER]),
    roles: [
        role("everyone", 0, ["send_messages", "add_reactions", "create_invite", "connect"]),
        role("admin", 4, ["administrator"]),
        role("mod", 3, ["manage_messages", "kick_members", "ban_members", "pin_messages", "manage_roles"]),
        role("helper", 2, ["pin_messages"]),
        role("muted", 1, []),
    ],
    grants: [grant("admin", ADMIN), grant("mod", MOD), grant("helper", HELPER), grant("muted", MUTED)],
});

const input = (overrides: Partial<CompileRoomInput> = {}): CompileRoomInput => ({
    kind: "text",
    encrypted: false,
    roles: community,
    overwrites: [],
    current: { users: { [OWNER]: 100 }, users_default: 0, events_default: 0, state_default: 50 },
    creators: new Set(),
    actor: { userId: OWNER, level: 100 },
    now: 1000,
    ...overrides,
});

describe("compileRoom", () => {
    it("turns a chain of roles into levels and thresholds with nothing granted by accident", () => {
        const { content, overGrants, underGrants, blocked } = compileRoom(input());
        expect(content.users).toEqual({ [OWNER]: 100, [ADMIN]: 99, [MOD]: 50, [HELPER]: 1 });
        expect(content.kick).toBe(50);
        expect(content.ban).toBe(50);
        expect(content.redact).toBe(50);
        expect(content.events?.["m.room.pinned_events"]).toBe(1);
        expect(content.events?.["m.room.message"]).toBe(0);
        expect(content.events?.["m.reaction"]).toBe(0);
        // Nobody below the administrators may mention everyone or rename the channel.
        expect(content.notifications?.room).toBe(99);
        expect(content.events?.["m.room.name"]).toBe(99);
        expect(overGrants).toEqual([]);
        expect(underGrants).toEqual([]);
        expect(blocked).toEqual([]);
    });

    it("puts a timed-out member below everyone until the timeout ends, and back after", () => {
        const roles = community.withTimeout(ALICE, 5000).withTimeout(HELPER, 5000);
        const during = compileRoom(input({ roles }));
        // Below everyone: the homeserver refuses their messages and reactions, and the helper loses pinning too.
        expect(during.content.users?.[ALICE]).toBeLessThan(0);
        expect(during.content.users?.[HELPER]).toBeLessThan(0);
        expect(during.content.events?.["m.room.message"]).toBe(0);
        expect(during.content.events?.["m.reaction"]).toBe(0);

        const after = compileRoom(input({ roles, current: during.content, now: 5000 }));
        expect(after.content.users?.[ALICE]).toBeUndefined();
        expect(after.content.users?.[HELPER]).toBe(1);
    });

    it("leaves a room alone once it matches its roles", () => {
        const first = compileRoom(input());
        expect(first.changed).toBe(true);
        const again = compileRoom(input({ current: first.content }));
        expect(again.changed).toBe(false);
        expect(samePowerLevels(again.content, first.content)).toBe(true);
    });

    it("puts a channel's denied members below everyone, so the homeserver refuses their messages", () => {
        const overwrites: PermissionOverwrite[] = [
            { type: "role", id: "muted", allow: [], deny: ["send_messages", "add_reactions"] },
        ];
        const { content } = compileRoom(input({ overwrites }));
        expect(content.users?.[MUTED]).toBe(-1);
        expect(content.events?.["m.room.message"]).toBe(0);
        expect(content.events?.["m.reaction"]).toBe(0);
    });

    it("lets a channel allow only some roles to talk", () => {
        const overwrites: PermissionOverwrite[] = [
            { type: "role", id: "everyone", allow: [], deny: ["send_messages"] },
            { type: "role", id: "helper", allow: ["send_messages"], deny: [] },
        ];
        const { content, overGrants } = compileRoom(input({ overwrites }));
        expect(content.events?.["m.room.message"]).toBe(content.users?.[HELPER]);
        // Moderators rank above helpers, so they may talk too, which their roles alone would not allow.
        expect(overGrants).toEqual([{ permission: "send_messages", userIds: [MOD] }]);
    });

    it("keeps a private channel's actions to the people who may view it, and its invites to role managers", () => {
        const overwrites: PermissionOverwrite[] = [
            { type: "role", id: "everyone", allow: [], deny: ["view_channel"] },
            { type: "role", id: "helper", allow: ["view_channel"], deny: [] },
            { type: "member", id: MOD, allow: ["view_channel"], deny: [] },
        ];
        const { content } = compileRoom(input({ overwrites }));
        // Anyone who got into the channel without being allowed to view it can't post there.
        expect(content.events?.["m.room.message"]).toBe(content.users?.[HELPER]);
        expect(content.users?.[HELPER]).toBeGreaterThan(0);
        expect(content.users?.[MUTED]).toBeUndefined();
        // Only someone who may change who sees the channel can let someone in.
        expect(content.invite).toBe(content.users?.[MOD]);
        expect(compileRoom(input()).content.invite).toBe(0);
    });

    it("reports what a restricted moderator loses by sitting below everyone", () => {
        const roles = community.withMemberRoles(MOD, ["mod", "muted"]);
        const overwrites: PermissionOverwrite[] = [{ type: "role", id: "muted", allow: [], deny: ["send_messages"] }];
        const { content, underGrants } = compileRoom(input({ roles, overwrites }));
        expect(content.users?.[MOD]).toBe(-1);
        expect(underGrants.map((report) => report.permission)).toContain("kick_members");
    });

    it("leaves alone what the person applying the roles may not change", () => {
        const { content, blocked } = compileRoom(
            input({
                actor: { userId: MOD, level: 50 },
                current: { users: { [OWNER]: 100, [MOD]: 50 }, users_default: 0 },
            }),
        );
        expect(content.users?.[ADMIN]).toBeUndefined();
        expect(blocked).toContainEqual({ target: ADMIN, from: 0, to: 99 });
        // Thresholds above their own level are left as they were.
        expect(content.notifications?.room).toBeUndefined();
        expect(blocked).toContainEqual({ target: "notification:room", from: 50, to: 99 });
    });

    it("keeps creators who outrank everyone out of the users", () => {
        const { content } = compileRoom(input({ creators: new Set([OWNER]), current: { users_default: 0 } }));
        expect(content.users?.[OWNER]).toBeUndefined();
    });

    it("demotes people the roles no longer make administrators", () => {
        const roles = community.withMemberRoles(ADMIN, []);
        const { content } = compileRoom(input({ roles, current: { users: { [OWNER]: 100, [ADMIN]: 99 } } }));
        expect(content.users?.[ADMIN]).toBeUndefined();
    });

    it("governs the server room's own actions", () => {
        const { content } = compileRoom(input({ kind: "server" }));
        expect(content.events?.["io.aether.role"]).toBe(50);
        expect(content.events?.["m.space.child"]).toBe(99);
        expect(content.events?.["m.room.message"]).toBeUndefined();
        expect(content.kick).toBe(50);
    });

    it("governs joining calls in voice channels", () => {
        const roles = community.withRole({ ...community.everyone, permissions: new Set(["send_messages"]) });
        const { content } = compileRoom(input({ kind: "voice", roles }));
        expect(content.events?.["org.matrix.msc3401.call.member"]).toBe(99);
        expect(content.events?.["io.aether.soundboard.play"]).toBe(99);
        const encrypted = compileRoom(input({ kind: "voice", roles, encrypted: true }));
        expect(encrypted.content.events?.["io.aether.soundboard.play"]).toBeUndefined();
    });

    it("keeps keys it does not govern", () => {
        const { content } = compileRoom(
            input({ current: { users: { [OWNER]: 100 }, events: { "m.room.tombstone": 150 }, historical: 1 } }),
        );
        expect(content.events?.["m.room.tombstone"]).toBe(150);
        expect(content.historical).toBe(1);
    });

    it("drops nobody into a level when the users are only cosmetically different", () => {
        const roles = ServerRoles.from({
            owners: new Set([OWNER]),
            roles: [role("everyone", 0, ["send_messages"]), role("vip", 1, [])],
            grants: [grant("vip", ALICE)],
        });
        const { content } = compileRoom(input({ roles, current: { users: { [OWNER]: 100, [ALICE]: 20 } } }));
        expect(content.users).toEqual({ [OWNER]: 100 });
    });
});
