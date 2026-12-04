/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    encodeUnpaddedBase64,
    encodeUnpaddedBase64Url,
    EventType,
    type IEvent,
    RoomType,
} from "matrix-js-sdk/src/matrix";

/** The Space allowed to auto-join members to this channel, committed in the room's creation event. */
export const AUTO_JOIN_SPACE_FIELD = "io.aether.auto_join_space";

/** The channel creation event data carried in the Space's child link. */
export const CHANNEL_CREATION_FIELD = "io.aether.channel_creation";

/** The fields needed to reconstruct a version 12 room's creation event. */
export type ChannelCreation = Pick<IEvent, "content" | "origin_server_ts" | "sender">;

const V12_ROOM_ID = /^![A-Za-z0-9_-]{43}$/;

function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
    if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        const members = Object.keys(record)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
        return `{${members.join(",")}}`;
    }
    return JSON.stringify(value);
}

/** Version 12 room IDs are the reference hash of the creation event. */
export function usesHashedRoomId(roomId: string): boolean {
    return V12_ROOM_ID.test(roomId);
}

/**
 * Identifies the creator of a version 12 room after verifying that it was created for this Space.
 * The creation event has no predecessor or auth events. Its content survives redaction, so
 * the reference hash covers the same event fields as the content hash, plus the hash itself.
 */
export async function verifiedChannelCreator(
    roomId: string,
    spaceId: string,
    proof: unknown,
): Promise<string | undefined> {
    if (!usesHashedRoomId(roomId) || !proof || typeof proof !== "object") return;
    const { content, origin_server_ts, sender } = proof as Partial<ChannelCreation>;
    if (
        typeof sender !== "string" ||
        !content ||
        content.room_version !== "12" ||
        content[AUTO_JOIN_SPACE_FIELD] !== spaceId ||
        content.type === RoomType.Space ||
        !Number.isSafeInteger(origin_server_ts)
    ) {
        return;
    }
    try {
        const event = {
            auth_events: [],
            content,
            depth: 1,
            origin_server_ts,
            prev_events: [],
            sender,
            state_key: "",
            type: EventType.RoomCreate,
        };
        const encoded = new TextEncoder().encode(canonicalJson(event));
        if (encoded.length > 8_192) return;
        const hash = await crypto.subtle.digest("SHA-256", encoded);
        const reference = new TextEncoder().encode(
            canonicalJson({ ...event, hashes: { sha256: encodeUnpaddedBase64(new Uint8Array(hash)) } }),
        );
        const referenceHash = encodeUnpaddedBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", reference)));
        if (`!${referenceHash}` === roomId) return sender;
    } catch {
        // Some environments do not have Web Crypto, so they cannot verify the creation event.
    }
}
