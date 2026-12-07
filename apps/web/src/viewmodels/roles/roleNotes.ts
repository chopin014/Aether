/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import { type RoomPlan } from "../../roles/applyRoles";
import { PERMISSION_INFO, type Permission } from "../../roles/permissions";

/** How many notes on how Matrix carries out the roles are listed at most. */
const MAX_NOTES = 20;

/**
 * Plain-language notes on how Matrix carries out the roles in some rooms: permissions given or lost by rank, and what
 * the user lacks the power to change.
 */
export function roleNotes(plans: RoomPlan[]): string[] {
    const notes: string[] = [];
    const title = (permission: Permission): string => _t(PERMISSION_INFO[permission].title);
    for (const { room, compiled } of plans) {
        const channel = room.name;
        for (const grant of compiled.overGrants) {
            notes.push(
                _t("roles|note_over_grant", {
                    channel,
                    permission: title(grant.permission),
                    count: grant.userIds.length,
                }),
            );
        }
        for (const grant of compiled.underGrants) {
            notes.push(
                _t("roles|note_under_grant", {
                    channel,
                    permission: title(grant.permission),
                    count: grant.userIds.length,
                }),
            );
        }
        if (compiled.blocked.length > 0) notes.push(_t("roles|note_blocked", { channel }));
    }
    for (const { room, access } of plans) {
        if (!access) continue;
        const { blocked } = access;
        if (blocked.joinRules) notes.push(_t("roles|note_access_join_rules", { channel: room.name }));
        if (blocked.remove.length > 0) {
            notes.push(_t("roles|note_access_remove", { channel: room.name, count: blocked.remove.length }));
        }
        if (blocked.invite.length > 0) {
            notes.push(_t("roles|note_access_invite", { channel: room.name, count: blocked.invite.length }));
        }
    }
    // Rooms whose levels this user can't write at all; a room whose levels haven't loaded yet isn't one of them.
    for (const { room, compiled, writable } of plans) {
        if (writable || !compiled.changed || !room.currentState.getStateEvents(EventType.RoomPowerLevels, "")) continue;
        notes.push(_t("roles|note_no_power", { channel: room.name }));
    }
    return notes.slice(0, MAX_NOTES);
}
