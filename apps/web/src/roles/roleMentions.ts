/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/*
 * Mentioning a role, as on Discord: `@Moderators` notifies everyone holding the role who can see the channel.
 *
 * Matrix has no role mentions, so a message carries one in two forms:
 * - Its HTML holds `<span data-aether-role="ID">@Moderators</span>`, which Aether draws in the role's colour. Other
 *   apps drop the attribute and show the text.
 * - Its intentional mentions (`m.mentions.user_ids`) list the role's members in the channel, worked out when it is
 *   sent. Every Matrix app and push gateway notifies them from that list, as for any mention of a person.
 */

import escapeHtml from "escape-html";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import { channelOverwrites, RoleStore } from "./RoleStore";
import { EVERYONE_ROLE_ID, type Role } from "./roleEvents";
import { type ServerRoles } from "./ServerRoles";

/** The HTML attribute marking a role mention. Its value is the role's ID. */
export const ROLE_MENTION_ATTRIBUTE = "data-aether-role";

/**
 * The most people a message's role mentions notify. Every one of them is listed in the event, and a homeserver refuses
 * events over 64 KiB, encrypted ones a third larger again, so a mention of a bigger role notifies only this many.
 */
export const MAX_ROLE_MENTION_USERS = 500;

/** Role IDs that can be written into an HTML attribute as they are. Aether's own are 16 letters and digits. */
const SAFE_ROLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether a role ID can be written into a message. */
export function isSafeRoleId(roleId: string): boolean {
    return SAFE_ROLE_ID.test(roleId);
}

/** The text a role mention shows and reads as in plain text: `@` and the role's name on one line. */
export function roleMentionText(name: string): string {
    return `@${name.replace(/\s+/g, " ").trim()}`;
}

/** The tag a role mention opens with in a message's HTML. */
export function roleMentionOpenTag(roleId: string): string {
    if (!isSafeRoleId(roleId)) throw new Error("A role mention needs a plain role ID");
    return `<span ${ROLE_MENTION_ATTRIBUTE}="${roleId}">`;
}

/**
 * Matches exactly the tag {@link roleMentionOpenTag} writes, so the Markdown step can keep it as HTML. Anything else
 * that looks like a span stays text, as before.
 */
export const ROLE_MENTION_OPEN_TAG_REGEX = /^<span data-aether-role="[A-Za-z0-9_-]{1,64}">$/;

/** A role mention in a message's HTML, for messages sent without Markdown. */
export function roleMentionHtml(roleId: string, text: string): string {
    return `${roleMentionOpenTag(roleId)}${escapeHtml(text)}</span>`;
}

/** The server whose roles a room's role mentions name, and its roles. Undefined outside servers. */
function rolesFor(client: MatrixClient, room: Room): { space: Room; roles: ServerRoles } | undefined {
    return RoleStore.instance.rolesForRoom(client, room);
}

/**
 * Whether someone may notify a role's members in a room: anyone may when the role is mentionable, as on Discord, and
 * otherwise only people who may mention everyone there. Mentioning it anyway still shows it, but notifies nobody.
 */
export function mayNotifyRole(client: MatrixClient, room: Room, senderId: string, role: Role): boolean {
    if (role.id === EVERYONE_ROLE_ID) return false;
    if (role.mentionable) return true;
    const found = rolesFor(client, room);
    if (!found) return false;
    // In the server itself there are no channel overrides.
    const overwrites = room === found.space ? [] : channelOverwrites(room, found.roles);
    return found.roles.channelPermissions(senderId, overwrites).has("mention_everyone");
}

/** A role someone may mention in a room, and how many people the mention would notify. */
export interface MentionableRole {
    role: Role;
    /** How many people it notifies: none when the sender may not notify it. */
    notifies: number;
}

/**
 * The roles someone may mention in a room, highest first: those whose members they may notify. As on Discord, a role
 * that isn't mentionable is only offered to people who may mention everyone.
 */
export function mentionableRoles(client: MatrixClient, room: Room, senderId: string): MentionableRole[] {
    const found = rolesFor(client, room);
    if (!found) return [];
    return found.roles.roles
        .filter((role) => mayNotifyRole(client, room, senderId, role))
        .map((role) => ({ role, notifies: roleMentionTargets(client, room, role.id, senderId).length }));
}

/**
 * Who a mention of a role notifies in a room: its members who are in the room, apart from the sender, when the sender
 * may notify the role. In a private channel those are just the members who may see it.
 */
export function roleMentionTargets(client: MatrixClient, room: Room, roleId: string, senderId: string): string[] {
    const found = rolesFor(client, room);
    const role = found?.roles.role(roleId);
    if (!found || !role || !mayNotifyRole(client, room, senderId, role)) return [];
    return found.roles.membersOf(roleId).filter((userId) => {
        if (userId === senderId) return false;
        const membership = room.getMember(userId)?.membership;
        return membership === KnownMembership.Join || membership === KnownMembership.Invite;
    });
}

/** A role named in a message, read for drawing: the role as it is now, or undefined when it no longer exists. */
export function mentionedRole(client: MatrixClient, room: Room, roleId: string): Role | undefined {
    const role = rolesFor(client, room)?.roles.role(roleId);
    return role && role.id !== EVERYONE_ROLE_ID ? role : undefined;
}
