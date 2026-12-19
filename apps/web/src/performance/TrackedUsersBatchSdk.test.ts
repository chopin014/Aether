import { describe, expect, it, vi } from "vitest";
import type * as RustSdkCryptoJs from "@matrix-org/matrix-sdk-crypto-wasm";
import { type Room, type RoomMember } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
// Test the actual patched SDK code rather than an application mock.
// oxlint-disable-next-line no-restricted-imports
import { RoomEncryptor } from "matrix-js-sdk/src/rust-crypto/RoomEncryptor";
// oxlint-disable-next-line no-restricted-imports
import { type KeyClaimManager } from "matrix-js-sdk/src/rust-crypto/KeyClaimManager";
// oxlint-disable-next-line no-restricted-imports
import { type OutgoingRequestsManager } from "matrix-js-sdk/src/rust-crypto/OutgoingRequestsManager";

/** Stands in for the machine: records the users each `updateTrackedUsers` call was given. */
class FakeMachine {
    public calls: string[][] = [];
    public fail = false;

    public async updateTrackedUsers(users: RustSdkCryptoJs.UserId[]): Promise<void> {
        this.calls.push(users.map((user) => user.toString()));
        if (this.fail) throw new Error("store closed");
    }

    public get handedOver(): Set<string> {
        return new Set(this.calls.flat());
    }
}

function member(userId: string): RoomMember {
    return { userId, membership: "join" } as RoomMember;
}

function room(roomId: string, userIds: string[]): Room {
    return {
        roomId,
        getJoinedMembers: () => userIds.map(member),
        shouldEncryptForInvitedMembers: () => false,
    } as unknown as Room;
}

/** A room's encryptor made, then its members reported one at a time, as loading the room's state does. */
function loadRoom(machine: FakeMachine, roomId: string, userIds: string[]): void {
    const encryptor = new RoomEncryptor(
        logger,
        machine as unknown as RustSdkCryptoJs.OlmMachine,
        {} as KeyClaimManager,
        {} as OutgoingRequestsManager,
        room(roomId, userIds),
        { algorithm: "m.megolm.v1.aes-sha2" },
    );
    for (const userId of userIds) encryptor.onRoomMembership(member(userId));
}

/** Lets the microtasks run and a task pass, as each room is loaded after a wait for the store. */
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("tracked users at start", () => {
    it("hands each user to the machine once, not once per room and per member", async () => {
        const machine = new FakeMachine();
        for (let i = 0; i < 14; i++) {
            loadRoom(machine, `!room${i}:example.com`, ["@me:example.com", "@bot:example.com"]);
            await nextTask();
        }

        expect(machine.calls.length, "updateTrackedUsers calls").toBe(1);
        expect(machine.calls).toEqual([["@me:example.com", "@bot:example.com"]]);
    });

    it("hands over users first seen in a later room", async () => {
        const machine = new FakeMachine();
        loadRoom(machine, "!a:example.com", ["@me:example.com", "@bot:example.com"]);
        await nextTask();
        loadRoom(machine, "!b:example.com", ["@me:example.com", "@carol:example.com", "@dan:example.com"]);
        await nextTask();

        expect(machine.calls).toEqual([
            ["@me:example.com", "@bot:example.com"],
            ["@carol:example.com", "@dan:example.com"],
        ]);
    });

    it("hands users over again after a call failed", async () => {
        const machine = new FakeMachine();
        const error = vi.spyOn(logger, "error").mockImplementation(() => {});
        machine.fail = true;
        loadRoom(machine, "!a:example.com", ["@me:example.com"]);
        await nextTask();
        machine.fail = false;
        loadRoom(machine, "!b:example.com", ["@me:example.com"]);
        await nextTask();

        expect(machine.calls).toEqual([["@me:example.com"], ["@me:example.com"]]);
        expect(error).toHaveBeenCalledTimes(1);
        error.mockRestore();
    });

    it("keeps each machine's users apart", async () => {
        const first = new FakeMachine();
        const second = new FakeMachine();
        loadRoom(first, "!a:example.com", ["@me:example.com"]);
        loadRoom(second, "!a:example.com", ["@me:example.com"]);
        await nextTask();

        expect(first.handedOver).toEqual(new Set(["@me:example.com"]));
        expect(second.handedOver).toEqual(new Set(["@me:example.com"]));
    });
});
