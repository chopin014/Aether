/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

/** Emitted with a room ID when a room starts being created, as it may already be listed. */
export const ROOM_CREATION_STARTED = "room_creation_started";
/** Emitted with a room ID when a room stops being created and may be listed. */
export const ROOM_CREATION_FINISHED = "room_creation_finished";

type RoomCreationEvent = typeof ROOM_CREATION_STARTED | typeof ROOM_CREATION_FINISHED;
type RoomCreationHandlers = Record<RoomCreationEvent, (roomId: string) => void>;

const creating = new Set<string>();
const emitter = new TypedEventEmitter<RoomCreationEvent, RoomCreationHandlers>();

/**
 * Rooms that are being set up for a conversation the user started, which only show once their first messages are in
 * them. Until then the conversation is shown from its local room, and a half-made room would show as an empty one.
 */
export const roomsBeingCreated = {
    /** Hides the room until {@link roomsBeingCreated.finish} is called for it. */
    start(roomId: string): void {
        creating.add(roomId);
        emitter.emit(ROOM_CREATION_STARTED, roomId);
    },

    /** Lets the room show again, telling listeners so they can list it. */
    finish(roomId: string): void {
        if (creating.delete(roomId)) emitter.emit(ROOM_CREATION_FINISHED, roomId);
    },

    has(roomId: string): boolean {
        return creating.has(roomId);
    },

    on(event: RoomCreationEvent, listener: (roomId: string) => void): void {
        emitter.on(event, listener);
    },

    off(event: RoomCreationEvent, listener: (roomId: string) => void): void {
        emitter.off(event, listener);
    },
};
