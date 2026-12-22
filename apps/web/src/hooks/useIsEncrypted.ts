/*
Copyright 2024 New Vector Ltd.
Copyright 2020 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type MatrixClient, type MatrixEvent, type Room, EventType } from "matrix-js-sdk/src/matrix";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";

import { useRoomState } from "./useRoomState.ts";
import { useAsyncMemo } from "./useAsyncMemo.ts";
import { LocalRoom } from "../models/LocalRoom.ts";

/** The one encryption algorithm crypto accepts from a room's `m.room.encryption` state event. */
const MEGOLM_ALGORITHM = "m.megolm.v1.aes-sha2";

/**
 * Check if a room is encrypted.
 * If the room is a LocalRoom, check the state directly.
 * If the room's state enables Megolm, it is encrypted.
 * Otherwise, use the crypto API to check if encryption is enabled in the room.
 *
 * @param room - The room to check.
 * @param cryptoApi - The crypto API from the Matrix client.
 */
export async function isRoomEncrypted(room: Room, cryptoApi: CryptoApi): Promise<boolean> {
    if (room instanceof LocalRoom) {
        // For local room check the state.
        // The crypto check fails because the room ID is not valid (it is a local id)
        return room.isEncryptionEnabled();
    }

    // Crypto takes its settings from this same state event and never turns encryption off again, so it would answer
    // yes. Asking it reads its store, which held a room's messages back by about 20 ms on the room's first open, and
    // every view of the room asked again.
    if (stateEnablesMegolm(room)) return true;

    return await cryptoApi.isEncryptionEnabledInRoom(room.roomId);
}

/** Whether the room's current state holds an `m.room.encryption` event for Megolm. */
function stateEnablesMegolm(room: Room): boolean {
    const event = room.currentState?.getStateEvents(EventType.RoomEncryption, "");
    return event?.getContent().algorithm === MEGOLM_ALGORITHM;
}

// Hook to simplify watching whether a Matrix room is encrypted, returns null if room is undefined or the state is loading
export function useIsEncrypted(cli: MatrixClient, room?: Room): boolean | null {
    const encryptionStateEvent: MatrixEvent | undefined = useRoomState(
        room,
        (roomState) => roomState.getStateEvents(EventType.RoomEncryption)?.[0],
    );
    return useAsyncMemo(
        async () => {
            const crypto = cli.getCrypto();
            if (!room || !crypto) return null;

            return isRoomEncrypted(room, crypto);
        },
        [room, encryptionStateEvent],
        null,
    );
}
