// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room } from "matrix-js-sdk/src/matrix";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";
import { stubClient } from "test-utils";

import { isRoomEncrypted } from "./useIsEncrypted";

describe("isRoomEncrypted", () => {
    let room: Room;
    let crypto: CryptoApi;

    beforeEach(() => {
        const client = stubClient();
        room = new Room("!room:example.com", client, client.getSafeUserId());
        crypto = { isEncryptionEnabledInRoom: vi.fn().mockResolvedValue(false) } as unknown as CryptoApi;
    });

    const encryption = (content: object): MatrixEvent =>
        new MatrixEvent({
            type: EventType.RoomEncryption,
            state_key: "",
            sender: "@alice:example.com",
            content,
            event_id: "$encryption",
            room_id: room.roomId,
        });

    it("answers from a room's state that enables Megolm, without asking crypto", async () => {
        room.currentState.setStateEvents([encryption({ algorithm: "m.megolm.v1.aes-sha2" })]);

        await expect(isRoomEncrypted(room, crypto)).resolves.toBe(true);
        expect(crypto.isEncryptionEnabledInRoom).not.toHaveBeenCalled();
    });

    it("asks crypto about a room whose state has no encryption event", async () => {
        vi.mocked(crypto.isEncryptionEnabledInRoom).mockResolvedValue(true);

        // Crypto remembers rooms that were encrypted even if their state no longer says so.
        await expect(isRoomEncrypted(room, crypto)).resolves.toBe(true);
        expect(crypto.isEncryptionEnabledInRoom).toHaveBeenCalledWith(room.roomId);
    });

    it("asks crypto about a room whose encryption event it would not take", async () => {
        room.currentState.setStateEvents([encryption({})]);

        await expect(isRoomEncrypted(room, crypto)).resolves.toBe(false);
        expect(crypto.isEncryptionEnabledInRoom).toHaveBeenCalledTimes(1);
    });
});
