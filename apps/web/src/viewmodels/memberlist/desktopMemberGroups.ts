/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { type RoomMember as Member } from "../../models/rooms/RoomMember";
import { SEPARATOR, type MemberWithSeparator } from "../../components/viewmodels/memberlist/MemberListViewModel";
import { _t } from "../../languageHandler";
import { getPowerLevelRole } from "../../Roles";
import { RoleStore } from "../../roles/RoleStore";

/** A non-focusable heading in the desktop member list. Counts include only visible matching members. */
export interface DesktopMemberHeading {
    heading: string;
    count: number;
    key: string;
}

/** Existing member rows interleaved with desktop group headings. */
export type DesktopMemberListItem = MemberWithSeparator | DesktopMemberHeading;

/** Whether an item is a group heading rather than a member row. */
export function isMemberHeading(item: DesktopMemberListItem): item is DesktopMemberHeading {
    return typeof item === "object" && "heading" in item;
}

/**
 * Group the channel's visible members by presence and role. On a server with roles, online members are listed under
 * their highest role shown separately (as in Discord); otherwise under their highest standard Matrix role.
 * In a Space, only joined Space members receive Space roles; channel power never supplies a missing server role.
 * Missing or unsupported presence is presented in Offline alongside received offline states.
 */
export function groupDesktopMembers(
    members: MemberWithSeparator[],
    isPresenceEnabled: boolean,
    roleSpace: Room | null,
    language: string,
): DesktopMemberListItem[] {
    // Groups by key, each with its heading and rank: higher ranks are listed first.
    const roles = new Map<string, { heading: string; rank: number; members: MemberWithSeparator[] }>();
    const serverRoles = roleSpace ? RoleStore.instance.rolesOf(roleSpace) : undefined;
    const roleRanks = new Map(serverRoles?.roles.map((role, index) => [role.id, -index]));
    const addToGroup = (key: string, heading: string, rank: number, item: MemberWithSeparator): void => {
        const group = roles.get(key) ?? { heading, rank, members: [] };
        group.members.push(item);
        roles.set(key, group);
    };
    const others: MemberWithSeparator[] = [];
    const offline: MemberWithSeparator[] = [];
    // Local intent and Aether reports also work when homeserver presence is disabled.
    const knownState = (member: Member | undefined): string | undefined =>
        member?.presenceSource === "aether" ||
        member?.presenceSource === "local" ||
        (isPresenceEnabled && !member?.presenceSource)
            ? member?.presenceState
            : undefined;
    const invited: MemberWithSeparator[] = [];
    const seen = new Set<string>();
    for (const item of members) {
        if (item === SEPARATOR) continue;
        const member = item.member;
        const key = member ? member.userId : `invite-${item.threePidInvite.event.getStateKey()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!member || member.isInvite) {
            invited.push(item);
            continue;
        }
        const state = knownState(member);
        if (state !== "online" && state !== "unavailable" && state !== "busy") {
            offline.push(item);
            continue;
        }
        const spaceMember = roleSpace?.getMember(member.userId);
        if (serverRoles?.hasRoles) {
            const hoisted =
                spaceMember?.membership === KnownMembership.Join ? serverRoles.hoistRole(member.userId) : undefined;
            if (hoisted) addToGroup(`role-${hoisted.id}`, hoisted.name, roleRanks.get(hoisted.id)!, item);
            else others.push(item);
            continue;
        }
        const powerLevel = roleSpace
            ? spaceMember?.membership === KnownMembership.Join
                ? spaceMember.powerLevel
                : 0
            : member.powerLevel;
        const role = getPowerLevelRole(powerLevel);
        if (role) {
            addToGroup(`role-${role.level}`, role.label, role.level, item);
        } else {
            others.push(item);
        }
    }

    const collator = new Intl.Collator(language, { sensitivity: "base", ignorePunctuation: true });
    const sortKey = (item: MemberWithSeparator): string => {
        if (item === SEPARATOR) return "";
        return item.member?.name ?? item.threePidInvite?.event.getContent().display_name ?? "";
    };
    const identity = (item: MemberWithSeparator): string => {
        if (item === SEPARATOR) return "";
        return item.member?.userId ?? item.threePidInvite?.event.getStateKey() ?? "";
    };
    const result: DesktopMemberListItem[] = [];
    const append = (key: string, heading: string, rows: MemberWithSeparator[]): void => {
        if (!rows.length) return;
        rows.sort((a, b) => collator.compare(sortKey(a), sortKey(b)) || identity(a).localeCompare(identity(b)));
        result.push({ key, heading, count: rows.length }, ...rows);
    };
    for (const [key, group] of [...roles].sort(([, a], [, b]) => b.rank - a.rank)) {
        append(key, group.heading, group.members);
    }
    append("online", _t("desktop|contacts|online"), others);
    append("offline", _t("desktop|contacts|offline"), offline);
    append("invited", _t("desktop|members|invited"), invited);
    return result;
}
