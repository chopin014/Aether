/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, JoinRule, RoomType, type IContent, type MatrixClient } from "matrix-js-sdk/src/matrix";

import { readJoinableHint } from "../../stores/spaces/joinableChild";
import { CHANNEL_CREATION_FIELD, verifiedChannelCreator } from "./channelCreation";

/**
 * Get the route for an automatic join. A version 12 creation event can establish the link across
 * federation. For older channels, consult the target's state using the user's own homeserver.
 */
export async function getAutomaticChannelVia(
    client: MatrixClient,
    spaceId: string,
    roomId: string,
    child: IContent,
): Promise<string[] | undefined> {
    if (roomId === spaceId || readJoinableHint(child) === false) return;
    const creator = await verifiedChannelCreator(roomId, spaceId, child[CHANNEL_CREATION_FIELD]);
    const creatorDomain = /^@[^:]+:(.+)$/.exec(creator ?? "")?.[1];
    if (creatorDomain) return [creatorDomain];

    try {
        // Supplying a via server here would let the Space choose who vouches for the target.
        const summary = await client.getRoomSummary(roomId);
        if (summary.room_id !== roomId || summary.room_type === RoomType.Space) return;
        if (summary.join_rule === JoinRule.Restricted || String(summary.join_rule) === "knock_restricted") {
            if (Array.isArray(summary.allowed_room_ids) && summary.allowed_room_ids.includes(spaceId)) return [];
        } else if (summary.join_rule === JoinRule.Public && summary.world_readable) {
            const parent = await client.getStateEvent(roomId, EventType.SpaceParent, spaceId);
            if (
                parent.canonical === true &&
                Array.isArray(parent.via) &&
                parent.via.some((via: unknown) => typeof via === "string" && via.length > 0)
            )
                return [];
        }
    } catch {
        // This homeserver does not have enough information to verify the channel.
    }
}
