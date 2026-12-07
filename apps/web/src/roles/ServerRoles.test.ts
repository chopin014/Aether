/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { ServerRoles, type RoleEventInput, type RoleGrantInput, type TimeoutInput } from "./ServerRoles";
import { DEFAULT_EVERYONE_PERMISSIONS, PERMISSIONS } from "./permissions";

const OWNER = "@owner:example.org";
const MOD = "@mod:example.org";
const HELPER = "@helper:example.org";
const ALICE = "@alice:example.org";

const role = (
    id: string,
    position: number,
    permissions: string[],
    sender = OWNER,
    extra: object = {},
): RoleEventInput => ({
    id,
    sender,
    content: { name: id, position, permissions, ...extra },
});
const grant = (roleId: string, userId: string, sender = OWNER): RoleGrantInput => ({ roleId, userId, sender });

const server = (roles: RoleEventInput[], grants: RoleGrantInput[]): ServerRoles =>
    ServerRoles.from({ roles, grants, owners: new Set([OWNER]) });

describe("ServerRoles", () => {
    it("gives everyone the default permissions until the everyone role is written", () => {
        const roles = ServerRoles.empty(new Set([OWNER]));
        expect([...roles.serverPermissions(ALICE)].sort()).toEqual([...DEFAULT_EVERYONE_PERMISSIONS].sort());
        expect(roles.serverPermissions(OWNER).size).toBe(PERMISSIONS.length);
    });

    it("sorts roles by position, then by ID, and finds the colour, icon and hoisted role from the top", () => {
        const roles = server(
            [
                role("low", 1, [], OWNER, { colours: { primary: "#112233" }, hoist: true }),
                role("high", 5, [], OWNER, { icon: { emoji: "🔥" } }),
                role("mid", 3, [], OWNER, { colours: { primary: "#abcdef", secondary: "#000000" } }),
            ],
            [grant("low", ALICE), grant("high", ALICE), grant("mid", ALICE)],
        );
        expect(roles.rolesOf(ALICE).map((r) => r.id)).toEqual(["high", "mid", "low"]);
        expect(roles.colourRole(ALICE)?.id).toBe("mid");
        expect(roles.iconRole(ALICE)?.id).toBe("high");
        expect(roles.hoistRole(ALICE)?.id).toBe("low");
        expect(roles.membersOf("mid")).toEqual([ALICE]);
    });

    it("gives administrators every permission", () => {
        const roles = server([role("admin", 1, ["administrator"])], [grant("admin", ALICE)]);
        expect(roles.serverPermissions(ALICE).size).toBe(PERMISSIONS.length);
    });

    describe("channel overrides, in Discord's order", () => {
        const roles = server(
            [role("everyone", 0, ["send_messages", "add_reactions"]), role("muted", 1, []), role("vip", 2, [])],
            [grant("muted", ALICE), grant("vip", ALICE), grant("vip", MOD)],
        );

        it("applies the everyone override, then all role overrides together, then the member override", () => {
            const overwrites = [
                { type: "role" as const, id: "everyone", allow: [], deny: ["send_messages" as const] },
                { type: "role" as const, id: "muted", allow: [], deny: ["add_reactions" as const] },
                {
                    type: "role" as const,
                    id: "vip",
                    allow: ["send_messages" as const, "add_reactions" as const],
                    deny: [],
                },
            ];
            // A role's allow beats another role's deny.
            expect(roles.channelPermissions(ALICE, overwrites).has("add_reactions")).toBe(true);
            expect(roles.channelPermissions(ALICE, overwrites).has("send_messages")).toBe(true);
            expect(roles.channelPermissions(HELPER, overwrites).has("send_messages")).toBe(false);
            // The member's own override wins over everything.
            const own = [
                ...overwrites,
                { type: "member" as const, id: ALICE, allow: [], deny: ["send_messages" as const] },
            ];
            expect(roles.channelPermissions(ALICE, own).has("send_messages")).toBe(false);
        });

        it("never lets an override restrict an administrator", () => {
            const admins = server([role("admin", 3, ["administrator"])], [grant("admin", ALICE)]);
            const overwrites = [{ type: "member" as const, id: ALICE, allow: [], deny: ["send_messages" as const] }];
            expect(admins.channelPermissions(ALICE, overwrites).has("send_messages")).toBe(true);
        });

        it("makes a channel private by taking View Channel from everyone, and lets in only who is allowed it", () => {
            const overwrites = [
                { type: "role" as const, id: "everyone", allow: [], deny: ["view_channel" as const] },
                { type: "role" as const, id: "vip", allow: ["view_channel" as const], deny: [] },
            ];
            expect(roles.isPrivateChannel(overwrites)).toBe(true);
            expect(roles.isPrivateChannel([])).toBe(false);
            expect(roles.canViewChannel(MOD, overwrites)).toBe(true);
            expect(roles.canViewChannel(OWNER, overwrites)).toBe(true);
            // Someone who may not view a channel may do nothing in it either, whatever else they were allowed.
            expect(roles.canViewChannel(HELPER, overwrites)).toBe(false);
            expect(roles.channelPermissions(HELPER, overwrites).size).toBe(0);
        });

        it("only takes an override's allows as far as its writer could grant them", () => {
            const mods = server([role("mod", 2, ["manage_roles", "kick_members"])], [grant("mod", MOD)]);
            const overwrites = [
                {
                    type: "member" as const,
                    id: MOD,
                    allow: ["kick_members" as const, "ban_members" as const, "view_channel" as const],
                    deny: ["send_messages" as const],
                },
            ];
            expect(mods.trustedOverwrites(overwrites, MOD)[0]).toMatchObject({
                allow: ["kick_members", "view_channel"],
                deny: ["send_messages"],
            });
            expect(mods.trustedOverwrites(overwrites, OWNER)).toEqual(overwrites);
            expect(mods.trustedOverwrites(overwrites, undefined)[0].allow).toEqual([]);
        });
    });

    describe("hierarchy", () => {
        const roles = server(
            [
                role("admin", 3, ["administrator"]),
                role("mod", 2, ["manage_roles", "kick_members"]),
                role("helper", 1, []),
            ],
            [grant("mod", MOD), grant("helper", HELPER)],
        );

        it("lets owners outrank everyone and others outrank only strictly lower roles", () => {
            expect(roles.outranks(OWNER, MOD)).toBe(true);
            expect(roles.outranks(MOD, OWNER)).toBe(false);
            expect(roles.outranks(MOD, HELPER)).toBe(true);
            expect(roles.outranks(HELPER, MOD)).toBe(false);
            // Someone with no roles ranks above nobody, even someone else with no roles.
            expect(roles.outranks(ALICE, "@bob:example.org")).toBe(false);
        });

        it("lets Manage Roles holders manage only the roles below their own", () => {
            expect(roles.canManageRole(MOD, roles.role("helper")!)).toBe(true);
            expect(roles.canManageRole(MOD, roles.role("mod")!)).toBe(false);
            expect(roles.canManageRole(MOD, roles.role("admin")!)).toBe(false);
            expect(roles.canManageRole(HELPER, roles.role("helper")!)).toBe(false);
        });

        it("lets owners, and holders of Manage Server and Manage Roles, view the server as their highest role or lower", () => {
            const helper = roles.role("helper")!;
            const mod = roles.role("mod")!;
            expect(roles.canViewServerAs(OWNER, roles.role("admin")!)).toBe(true);
            // Manage Roles alone isn't enough.
            expect(roles.canViewServerAs(MOD, helper)).toBe(false);
            const managers = roles.withRole({ ...mod, permissions: new Set(["manage_roles", "manage_server"]) });
            expect(managers.canViewServerAs(MOD, helper)).toBe(true);
            expect(managers.canViewServerAs(MOD, mod)).toBe(true);
            expect(managers.canViewServerAs(MOD, managers.everyone)).toBe(true);
            expect(managers.canViewServerAs(MOD, managers.role("admin")!)).toBe(false);
            expect(managers.canViewServerAs(HELPER, helper)).toBe(false);
        });

        it("locks the permissions an editor lacks, and those whose removal would lock themselves out", () => {
            const helper = roles.role("helper")!;
            expect(roles.permissionLock(MOD, helper, "kick_members")).toBeUndefined();
            expect(roles.permissionLock(MOD, helper, "ban_members")).toBe("not_held");
            const everyone = roles.withRole({ ...roles.everyone, permissions: new Set(["manage_roles"]) });
            const withoutMod = everyone.withMemberRoles(MOD, []);
            expect(withoutMod.permissionLock(MOD, withoutMod.everyone, "manage_roles")).toBe("self_lockout");
        });
    });

    describe("trust", () => {
        it("ignores permissions a role's editor could not grant, and reports them unconfirmed", () => {
            const roles = server(
                [
                    role("mod", 2, ["manage_roles", "kick_members"]),
                    role("helper", 1, ["kick_members", "administrator"], MOD),
                ],
                [grant("mod", MOD), grant("helper", HELPER, MOD)],
            );
            const helper = roles.role("helper")!;
            expect([...helper.permissions]).toEqual(["kick_members"]);
            expect([...(helper.unconfirmed ?? [])]).toEqual(["administrator"]);
            expect(roles.serverPermissions(HELPER).has("administrator")).toBe(false);
        });

        it("ignores roles given by someone who may not give them", () => {
            const roles = server(
                [role("admin", 3, ["administrator"]), role("mod", 2, ["manage_roles"]), role("helper", 1, [])],
                [grant("mod", MOD), grant("admin", MOD, MOD), grant("helper", ALICE, MOD), grant("mod", HELPER, ALICE)],
            );
            expect(roles.rolesOf(MOD).map((r) => r.id)).toEqual(["mod"]);
            expect(roles.rolesOf(ALICE).map((r) => r.id)).toEqual(["helper"]);
            expect(roles.rolesOf(HELPER)).toEqual([]);
        });

        it("follows trust as it spreads from the owners, whatever the order of events", () => {
            const roles = server(
                [role("helper", 1, ["kick_members"], MOD), role("mod", 2, ["manage_roles", "kick_members"])],
                [grant("helper", ALICE, MOD), grant("mod", MOD)],
            );
            expect(roles.rolesOf(ALICE).map((r) => r.id)).toEqual(["helper"]);
            expect(roles.serverPermissions(ALICE).has("kick_members")).toBe(true);
        });

        it("keeps a role below its editor's own, so nobody can climb over the administrators", () => {
            const roles = server(
                [
                    role("admin", 3, ["administrator"]),
                    role("mod", 2, ["manage_roles"]),
                    // The moderator made a role above the administrators', took it, then gave themselves Admin.
                    role("climb", 9, [], MOD),
                ],
                [grant("mod", MOD), grant("climb", MOD, MOD), grant("admin", MOD, MOD)],
            );
            expect(roles.roles.map((r) => r.id)).toEqual(["admin", "mod", "climb"]);
            expect(roles.rolesOf(MOD).map((r) => r.id)).toEqual(["mod", "climb"]);
            expect(roles.serverPermissions(MOD).has("administrator")).toBe(false);
        });

        it("accepts a role placed by someone ranking above the place", () => {
            const roles = server(
                [role("admin", 3, ["administrator"]), role("mod", 2, ["manage_roles"]), role("helper", 1.5, [], MOD)],
                [grant("mod", MOD)],
            );
            expect(roles.roles.map((r) => r.id)).toEqual(["admin", "mod", "helper"]);
            expect(roles.role("helper")!.position).toBe(1.5);
        });

        it("does not take a forged everyone role at its word", () => {
            const roles = server([role("everyone", 0, ["administrator", "send_messages"], ALICE)], []);
            expect(roles.serverPermissions(HELPER).size).toBe(0);
            expect([...(roles.everyone.unconfirmed ?? [])].sort()).toEqual(["administrator", "send_messages"]);
        });
    });

    it("computes permissions as if holding only the chosen roles, for View server as role", () => {
        const roles = server([role("mod", 2, ["kick_members"])], []);
        expect(roles.serverPermissions(OWNER, ["mod"]).has("kick_members")).toBe(true);
        expect(roles.serverPermissions(OWNER, ["mod"]).has("ban_members")).toBe(false);
    });

    it("only honours timeouts set by someone allowed to time that member out", () => {
        const roles = [
            role("admin", 3, ["administrator"]),
            role("mod", 2, ["timeout_members"]),
            role("helper", 1, ["timeout_members"]),
        ];
        const grants = [grant("admin", HELPER), grant("mod", MOD)];
        const timeout = (userId: string, sender: string, until = 5000): TimeoutInput => ({ userId, sender, until });
        const read = (timeouts: TimeoutInput[]): ServerRoles =>
            ServerRoles.from({ roles, grants, timeouts, owners: new Set([OWNER]) });

        // A moderator may time out a member, until the timeout ends.
        expect(read([timeout(ALICE, MOD)]).timedOutUntil(ALICE, 1000)).toBe(5000);
        expect(read([timeout(ALICE, MOD)]).timedOutUntil(ALICE, 5000)).toBeUndefined();
        // Nobody may time out an administrator or an owner, and a member without the permission may time out nobody.
        expect(read([timeout(HELPER, MOD)]).timedOutUntil(HELPER, 1000)).toBeUndefined();
        expect(read([timeout(OWNER, MOD)]).timedOutUntil(OWNER, 1000)).toBeUndefined();
        expect(read([timeout(MOD, ALICE)]).timedOutUntil(MOD, 1000)).toBeUndefined();
        // Owners may time out anyone below them.
        expect(read([timeout(MOD, OWNER)]).timedOutUntil(MOD, 1000)).toBe(5000);
        expect(read([timeout(MOD, OWNER), timeout(ALICE, MOD, 3000)]).nextTimeoutEnd(1000)).toBe(3000);
    });
});
