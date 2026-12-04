/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, type Room } from "matrix-js-sdk/src/matrix";

/** A Space has authority over a channel only when the channel's own canonical parent names it. */
export function isServerChannel(server: Room, room: Room): boolean {
    const child = server.currentState.getStateEvents(EventType.SpaceChild, room.roomId)?.getContent();
    const parent = room.currentState.getStateEvents(EventType.SpaceParent, server.roomId)?.getContent();
    return (
        Array.isArray(child?.via) &&
        child.via.some((via: unknown) => typeof via === "string" && via.length > 0) &&
        parent?.canonical === true &&
        Array.isArray(parent.via) &&
        parent.via.some((via: unknown) => typeof via === "string" && via.length > 0)
    );
}
