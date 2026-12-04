/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
    type ChannelAccessInput,
    type ChannelMembership,
    compileChannelAccess,
    hasAccessWork,
    PREVIOUS_JOIN_RULE_FIELD,
    PRIVATE_JOIN_RULE_FIELD,
} from "./channelAccess";

const ME = "@me:example.org";
const TEAM = "@team:example.org";
const NEWCOMER = "@newcomer:example.org";
const OUTSIDER = "@outsider:example.org";
const LEAVER = "@leaver:example.org";
const BANNED = "@banned:example.org";
const BOT = "@bot:example.org";
const CREATOR = "@creator:example.org";
const SPACE = "!space:example.org";

const restricted = { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: SPACE }] };
const viewers = new Set([ME, TEAM, NEWCOMER, LEAVER, BANNED]);

const input = (overrides: Partial<ChannelAccessInput> = {}): ChannelAccessInput => ({
    isPrivate: true,
    spaceId: SPACE,
    joinRules: restricted,
    supportsRestricted: true,
    serverMembers: new Set([ME, TEAM, NEWCOMER, OUTSIDER, LEAVER, BANNED, CREATOR]),
    memberships: new Map<string, ChannelMembership>([
        [ME, { membership: "join", sender: ME }],
        [TEAM, { membership: "join", sender: TEAM }],
        [OUTSIDER, { membership: "join", sender: OUTSIDER }],
        [LEAVER, { membership: "leave", sender: LEAVER }],
        [BANNED, { membership: "ban", sender: ME }],
        // Not a member of the server, such as a bridge's bot: roles say nothing about them.
        [BOT, { membership: "join", sender: BOT }],
        [CREATOR, { membership: "join", sender: CREATOR }],
    ]),
    canView: (userId) => viewers.has(userId),
    actorId: ME,
    levels: { users: { [ME]: 50 }, kick: 50, invite: 50, events: { "m.room.join_rules": 50 } },
    creators: new Set([CREATOR]),
    ...overrides,
});

describe("compileChannelAccess", () => {
    it("closes a channel being made private, removes who may not view it and invites who may", () => {
        const plan = compileChannelAccess(input());
        expect(plan.joinRules).toEqual({
            join_rule: "invite",
            [PRIVATE_JOIN_RULE_FIELD]: true,
            [PREVIOUS_JOIN_RULE_FIELD]: restricted,
        });
        // The creator outranks everyone and the bot isn't in the server, so both are left alone.
        expect(plan.remove).toEqual([OUTSIDER]);
        // Someone who left the channel on their own, or was banned from it, isn't asked back.
        expect(plan.invite).toEqual([NEWCOMER]);
        expect(plan.blocked).toEqual({ joinRules: false, invite: [], remove: [] });
    });

    it("asks back someone who left on their own when a manager has just given them access", () => {
        const plan = compileChannelAccess(input({ reinvite: new Set([LEAVER]) }));
        expect(plan.invite).toEqual([LEAVER, NEWCOMER]);
    });

    it("leaves a private channel alone once its members are who may view it", () => {
        const memberships = new Map<string, ChannelMembership>([
            [ME, { membership: "join" }],
            [TEAM, { membership: "join" }],
            [NEWCOMER, { membership: "invite", sender: ME }],
            [OUTSIDER, { membership: "leave", sender: ME }],
            [LEAVER, { membership: "leave", sender: LEAVER }],
            [BANNED, { membership: "ban", sender: ME }],
        ]);
        const joinRules = { join_rule: "invite", [PRIVATE_JOIN_RULE_FIELD]: true };
        const plan = compileChannelAccess(input({ memberships, joinRules }));
        expect(hasAccessWork(plan)).toBe(false);
    });

    it("opens a channel made public again with the join rules it had, removing nobody", () => {
        const joinRules = {
            join_rule: "invite",
            [PRIVATE_JOIN_RULE_FIELD]: true,
            [PREVIOUS_JOIN_RULE_FIELD]: restricted,
        };
        const plan = compileChannelAccess(input({ isPrivate: false, joinRules }));
        expect(plan.joinRules).toEqual(restricted);
        expect(plan.invite).toEqual([]);
        expect(plan.remove).toEqual([]);
    });

    it("opens a channel to the server's members when it had no other join rules to go back to", () => {
        const joinRules = { join_rule: "invite", [PRIVATE_JOIN_RULE_FIELD]: true, [PREVIOUS_JOIN_RULE_FIELD]: {} };
        expect(compileChannelAccess(input({ isPrivate: false, joinRules })).joinRules).toEqual(restricted);
        expect(
            compileChannelAccess(input({ isPrivate: false, joinRules, supportsRestricted: false })).joinRules,
        ).toEqual({ join_rule: "public" });
    });

    it("never opens up a channel that was invite-only before Aether made it private", () => {
        const plan = compileChannelAccess(input({ isPrivate: false, joinRules: { join_rule: "invite" } }));
        expect(hasAccessWork(plan)).toBe(false);
    });

    it("lists what the user lacks the power to do instead of trying", () => {
        const plan = compileChannelAccess(input({ levels: { users: { [ME]: 10, [OUTSIDER]: 20 }, kick: 5 } }));
        expect(plan.joinRules).toBeUndefined();
        expect(plan.remove).toEqual([]);
        expect(plan.invite).toEqual([NEWCOMER]);
        expect(plan.blocked).toEqual({ joinRules: true, invite: [], remove: [OUTSIDER] });
    });

    it("does nothing in a channel the user isn't in", () => {
        const memberships = new Map(input().memberships);
        memberships.delete(ME);
        const plan = compileChannelAccess(input({ memberships }));
        expect(hasAccessWork(plan)).toBe(false);
        expect(plan.blocked.joinRules).toBe(true);
    });
});
