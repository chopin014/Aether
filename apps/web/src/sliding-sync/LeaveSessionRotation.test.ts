/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent } from "matrix-js-sdk/src/matrix";
// These tests cover Aether's patch to the SDK's Rust crypto, so they use the real implementation.
// oxlint-disable-next-line no-restricted-imports
import { RustCrypto } from "matrix-js-sdk/src/rust-crypto/rust-crypto";

const roomId = "!room:example.org";

function leave(userId: string): MatrixEvent {
    return new MatrixEvent({
        type: EventType.RoomMember,
        room_id: roomId,
        state_key: userId,
        sender: userId,
        content: { membership: "leave" },
    });
}

/**
 * The part of RustCrypto that reacts to member events, without starting the encryption library: what it calls is
 * replaced by a session discard the test controls.
 */
function makeCrypto(): {
    crypto: RustCrypto;
    discards: Array<() => void>;
    forceDiscardSession: ReturnType<typeof vi.fn>;
} {
    const discards: Array<() => void> = [];
    const forceDiscardSession = vi.fn(() => new Promise<void>((resolve) => discards.push(resolve)));
    const crypto = Object.assign(Object.create(RustCrypto.prototype), {
        olmMachine: { userId: { toString: (): string => "@me:example.org" } },
        logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
        leaveDiscards: new Map(),
        forceDiscardSession,
    }) as RustCrypto;
    return { crypto, discards, forceDiscardSession };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("discarding a room's session when members leave", () => {
    it("discards once for a burst of leaves, such as restoring a saved room, and once more after it", async () => {
        const { crypto, discards, forceDiscardSession } = makeCrypto();
        for (let i = 0; i < 45; i++) crypto.onRoomStateEvent(leave(`@user${i}:example.org`), null!, null);
        expect(forceDiscardSession).toHaveBeenCalledTimes(1);

        // Leaves seen while that discard ran are answered by one more, so a session never outlives the last leave.
        discards.shift()!();
        await flush();
        expect(forceDiscardSession).toHaveBeenCalledTimes(2);
        discards.shift()!();
        await flush();
        expect(forceDiscardSession).toHaveBeenCalledTimes(2);
    });

    it("discards again for a leave that arrives after the last discard finished", async () => {
        const { crypto, discards, forceDiscardSession } = makeCrypto();
        crypto.onRoomStateEvent(leave("@a:example.org"), null!, null);
        discards.shift()!();
        await flush();

        crypto.onRoomStateEvent(leave("@b:example.org"), null!, null);
        expect(forceDiscardSession).toHaveBeenCalledTimes(2);
    });

    it("ignores joins and the user's own membership", () => {
        const { crypto, forceDiscardSession } = makeCrypto();
        crypto.onRoomStateEvent(
            new MatrixEvent({
                type: EventType.RoomMember,
                room_id: roomId,
                state_key: "@a:example.org",
                content: { membership: "join" },
            }),
            null!,
            null,
        );
        crypto.onRoomStateEvent(leave("@me:example.org"), null!, null);
        expect(forceDiscardSession).not.toHaveBeenCalled();
    });
});
