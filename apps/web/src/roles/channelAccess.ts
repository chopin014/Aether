/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * Carrying View Channel into Matrix.
 *
 * Matrix has no permission to see a room: whoever is in a room sees it. So a private channel is one only its viewers
 * are in. Its join rule becomes invite-only, viewers in the server are invited (and their Aether accepts), and server
 * members in it who may no longer view it are removed. Making it public again restores the join rule it had, so
 * every member of the server can join it again.
 */

import { EventType, KnownMembership, type Room } from "matrix-js-sdk/src/matrix";

import { type PowerLevelsContent } from "./compilePowerLevels";
import { type PermissionOverwrite } from "./roleEvents";
import { creatorsOf, hasChannelOverwrites } from "./RoleStore";
import { type ServerRoles } from "./ServerRoles";

/**
 * A field of the join rules of a channel Aether made private: `true`, so Aether only ever opens up a channel it closed.
 * Other apps ignore it.
 */
export const PRIVATE_JOIN_RULE_FIELD = "io.aether.private";

/** A field of the same join rules keeping the rules the channel had before, to restore when it is made public. */
export const PREVIOUS_JOIN_RULE_FIELD = "io.aether.previous";

/** The content of a join rules event, as far as access needs it. */
export type JoinRulesContent = { join_rule?: string; allow?: unknown[] } & Record<string, unknown>;

/** Someone's membership of a channel, and who set it. */
export interface ChannelMembership {
    membership: string;
    sender?: string;
}

/** What working out a channel's access needs. Pure, so it can be checked without a homeserver. */
export interface ChannelAccessInput {
    isPrivate: boolean;
    spaceId: string;
    joinRules: JoinRulesContent | undefined;
    /** Whether the room's version has the restricted join rule, which lets the server's members join. */
    supportsRestricted: boolean;
    /** The server's joined members. */
    serverMembers: ReadonlySet<string>;
    /** Everyone with a membership of the channel. */
    memberships: ReadonlyMap<string, ChannelMembership>;
    canView: (userId: string) => boolean;
    actorId: string;
    /** The channel's power levels once its roles are written. */
    levels: PowerLevelsContent;
    /** The channel's creators where they outrank everyone. */
    creators: ReadonlySet<string>;
    /** People to invite even if they once left on their own, because a manager has just given them access. */
    reinvite?: ReadonlySet<string>;
}

/** What has to change for a channel's members to be exactly who may view it. */
export interface ChannelAccessPlan {
    isPrivate: boolean;
    /** The join rules to write, or undefined when they are right already. */
    joinRules?: JoinRulesContent;
    /** Server members who may view the channel and aren't in it. */
    invite: string[];
    /** Server members in the channel, or invited to it, who may not view it. */
    remove: string[];
    /** What the user lacks the power to do, for someone with more power to finish. */
    blocked: { joinRules: boolean; invite: string[]; remove: string[] };
}

/** Whether a plan has anything the user can do. */
export function hasAccessWork(plan: ChannelAccessPlan | undefined): boolean {
    return !!plan && (!!plan.joinRules || plan.invite.length > 0 || plan.remove.length > 0);
}

/** Whether a plan has something the user lacks the power to do. */
export function hasBlockedAccess(plan: ChannelAccessPlan | undefined): boolean {
    return !!plan && (plan.blocked.joinRules || plan.blocked.invite.length > 0 || plan.blocked.remove.length > 0);
}

const INVITE_ONLY = "invite";

/** Work out who has to be let in or removed from a channel, and its join rules. */
export function compileChannelAccess(input: ChannelAccessInput): ChannelAccessPlan {
    const { isPrivate, joinRules, levels, actorId, creators, memberships } = input;
    const plan: ChannelAccessPlan = {
        isPrivate,
        invite: [],
        remove: [],
        blocked: { joinRules: false, invite: [], remove: [] },
    };
    const levelOf = (userId: string): number =>
        creators.has(userId) ? Infinity : (levels.users?.[userId] ?? levels.users_default ?? 0);
    const actorLevel = levelOf(actorId);
    const actorJoined = memberships.get(actorId)?.membership === KnownMembership.Join;
    const stateLevel = (type: string): number => levels.events?.[type] ?? levels.state_default ?? 50;

    const madePrivate = joinRules?.join_rule === INVITE_ONLY && joinRules[PRIVATE_JOIN_RULE_FIELD] === true;
    let wanted: JoinRulesContent | undefined;
    if (isPrivate && !madePrivate) {
        const { [PREVIOUS_JOIN_RULE_FIELD]: _older, ...previous } = joinRules ?? {};
        wanted = { join_rule: INVITE_ONLY, [PRIVATE_JOIN_RULE_FIELD]: true, [PREVIOUS_JOIN_RULE_FIELD]: previous };
    } else if (!isPrivate && madePrivate) {
        wanted = reopenedJoinRules(joinRules, input);
    }
    if (wanted) {
        if (actorJoined && actorLevel >= stateLevel(EventType.RoomJoinRules)) plan.joinRules = wanted;
        else plan.blocked.joinRules = true;
    }
    if (!isPrivate) return plan;

    // Removing comes first, so a channel being made private is never seen by someone who has just lost access.
    const mayKick = actorJoined && actorLevel >= (levels.kick ?? 50);
    for (const [userId, { membership }] of memberships) {
        if (userId === actorId || creators.has(userId) || !input.serverMembers.has(userId)) continue;
        const present = membership === KnownMembership.Join || membership === KnownMembership.Invite;
        if (!present && membership !== KnownMembership.Knock) continue;
        if (input.canView(userId)) continue;
        if (mayKick && levelOf(userId) < actorLevel) plan.remove.push(userId);
        else plan.blocked.remove.push(userId);
    }

    const mayInvite = actorJoined && actorLevel >= (levels.invite ?? 0);
    for (const userId of input.serverMembers) {
        if (userId === actorId || !input.canView(userId)) continue;
        const current = memberships.get(userId);
        if (current?.membership === KnownMembership.Join || current?.membership === KnownMembership.Invite) continue;
        if (current?.membership === KnownMembership.Ban) continue;
        // Someone who left the channel themselves chose to; they are only invited back when a manager adds them.
        const leftThemselves = current?.membership === KnownMembership.Leave && current.sender === userId;
        if (leftThemselves && !input.reinvite?.has(userId)) continue;
        if (mayInvite) plan.invite.push(userId);
        else plan.blocked.invite.push(userId);
    }
    plan.invite.sort();
    plan.remove.sort();
    return plan;
}

/** The join rules of a channel made public again: the ones it had, or else open to the server's members. */
function reopenedJoinRules(current: JoinRulesContent, input: ChannelAccessInput): JoinRulesContent {
    const previous = current[PREVIOUS_JOIN_RULE_FIELD] as JoinRulesContent | undefined;
    if (previous && typeof previous === "object" && previous.join_rule && previous.join_rule !== INVITE_ONLY) {
        return previous;
    }
    if (!input.supportsRestricted) return { join_rule: "public" };
    return { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: input.spaceId }] };
}

/** Whether a room version has the restricted join rule: version 8 onwards, and every version named otherwise. */
function supportsRestricted(version: string): boolean {
    const number = Number(version);
    return !Number.isInteger(number) || number >= 8;
}

/** A server's joined members. */
export function joinedMembersOf(space: Room): Set<string> {
    return new Set(
        space.currentState
            .getStateEvents(EventType.RoomMember)
            .filter((event) => event.getContent().membership === KnownMembership.Join)
            .map((event) => event.getStateKey()!),
    );
}

/**
 * Work out a channel's access from the client's view of it, or undefined for a channel without overrides, which roles
 * leave alone.
 */
export function planChannelAccess(
    room: Room,
    space: Room,
    serverMembers: ReadonlySet<string>,
    roles: ServerRoles,
    overwrites: readonly PermissionOverwrite[],
    actorId: string,
    levels: PowerLevelsContent,
    reinvite?: ReadonlySet<string>,
): ChannelAccessPlan | undefined {
    if (room === space || !hasChannelOverwrites(room)) return undefined;
    const memberships = new Map<string, ChannelMembership>();
    for (const event of room.currentState.getStateEvents(EventType.RoomMember)) {
        const membership = event.getContent().membership;
        if (typeof membership === "string") {
            memberships.set(event.getStateKey()!, { membership, sender: event.getSender() });
        }
    }
    return compileChannelAccess({
        isPrivate: roles.isPrivateChannel(overwrites),
        spaceId: space.roomId,
        joinRules: room.currentState.getStateEvents(EventType.RoomJoinRules, "")?.getContent<JoinRulesContent>(),
        supportsRestricted: supportsRestricted(room.getVersion()),
        serverMembers,
        memberships,
        canView: (userId) => roles.canViewChannel(userId, overwrites),
        actorId,
        levels,
        creators: creatorsOf(room),
        reinvite,
    });
}
