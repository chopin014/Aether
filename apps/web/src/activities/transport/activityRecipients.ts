/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { directPartners } from "../../presence/AetherPresenceRecipients";
import { type ActivityPrivacy, type ActivityViewer, isSharedInSpace } from "../presence/ActivityPrivacy";
import { MAX_ACTIVITY_RECIPIENTS } from "./activityWire";

/** Someone who receives activity updates, and how they know the sender. */
export interface ActivityRecipient {
    userId: string;
    viewer: ActivityViewer;
}

/**
 * The people this client sends its activity to under the given privacy choices: friends (people with a DM) first,
 * then members of Spaces where sharing is on, smallest Spaces first, capped at {@link MAX_ACTIVITY_RECIPIENTS}.
 * Never the account itself, ignored users or people the activity is hidden from. Sharing off yields nobody.
 */
export function selectActivityRecipients(client: MatrixClient, privacy: ActivityPrivacy): ActivityRecipient[] {
    if (!privacy.sharing || privacy.audience === "nobody") return [];
    const self = client.getUserId();
    const excluded = new Set([...client.getIgnoredUsers(), ...privacy.hiddenFrom]);
    const recipients = new Map<string, ActivityRecipient>();
    const add = (userId: string, viewer: ActivityViewer): void => {
        if (userId === self || excluded.has(userId) || recipients.has(userId)) return;
        if (recipients.size >= MAX_ACTIVITY_RECIPIENTS) return;
        recipients.set(userId, { userId, viewer });
    };

    for (const userId of directPartners(client)) add(userId, { relation: "friend", userId });

    if (privacy.audience === "friends-and-spaces") {
        const spaces = client
            .getRooms()
            .filter((room) => room.isSpaceRoom() && room.getMyMembership() === KnownMembership.Join)
            .map((room) => ({ room, count: room.getJoinedMemberCount() }))
            .sort((a, b) => a.count - b.count);
        for (const { room, count } of spaces) {
            if (!isSharedInSpace(privacy, room.roomId, count)) continue;
            for (const member of room.getJoinedMembers()) {
                add(member.userId, {
                    relation: "space-member",
                    spaceId: room.roomId,
                    memberCount: count,
                    userId: member.userId,
                });
            }
        }
    }
    return [...recipients.values()];
}
