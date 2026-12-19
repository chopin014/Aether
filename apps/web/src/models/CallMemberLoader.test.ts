// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { createTestClient } from "test-utils";

import { CallMemberLoader, callMembersWithoutRoomMembership } from "./CallMemberLoader";
import { SlidingSyncManager } from "../SlidingSyncManager";
import { type RoomStateDemand } from "../sliding-sync/RoomStateDemands";

const roomId = "!voice:server";
const NOW = 1_000_000_000;

function member(userId: string): MatrixEvent {
    return new MatrixEvent({
        type: EventType.RoomMember,
        state_key: userId,
        sender: userId,
        room_id: roomId,
        event_id: `$join-${userId}`,
        content: { membership: "join" },
    });
}

/** A legacy call membership of `userId`, sent `age` ms before {@link NOW}, lasting `expires` ms. */
function callMember(userId: string, { age = 1_000, expires = 300_000, left = false } = {}): MatrixEvent {
    return new MatrixEvent({
        type: EventType.GroupCallMemberPrefix,
        state_key: `_${userId}_DEVICE_m.call`,
        sender: userId,
        room_id: roomId,
        event_id: `$call-${userId}`,
        origin_server_ts: NOW - age,
        content: left ? {} : { application: "m.call", call_id: "", scope: "m.room", device_id: "DEVICE", expires },
    });
}

describe("callMembersWithoutRoomMembership", () => {
    it("names people in the call whose membership of the room is not loaded, and nobody else", () => {
        const client = createTestClient();
        const room = new Room(roomId, client, "@me:server");
        room.currentState.setStateEvents([
            member("@known:server"),
            callMember("@known:server"),
            callMember("@unknown:server"),
            callMember("@left:server", { left: true }),
            // Left behind by a client that crashed, long expired.
            callMember("@crashed:server", { age: 3_600_000 }),
            // Still within the time its last update gave it.
            callMember("@long:server", { age: 3_600_000, expires: 3_900_000 }),
        ]);

        expect(callMembersWithoutRoomMembership(room, NOW).sort()).toEqual(["@long:server", "@unknown:server"]);
    });
});

describe("CallMemberLoader", () => {
    afterEach(() => vi.restoreAllMocks());

    function setup(): {
        room: Room;
        loader: CallMemberLoader;
        demandRoomState: ReturnType<typeof vi.fn>;
        ready: () => void;
        release: ReturnType<typeof vi.fn>;
        settle: ReturnType<typeof vi.fn>;
        onLoadingChange: ReturnType<typeof vi.fn>;
    } {
        const client = createTestClient();
        const room = new Room(roomId, client, "@me:server");
        room.currentState.setStateEvents([
            callMember("@alice:server", { age: 0 }),
            callMember("@bob:server", { age: 0 }),
        ]);
        let ready!: () => void;
        const release = vi.fn();
        const demand: RoomStateDemand = {
            roomId,
            isReady: () => false,
            whenReady: () => new Promise<void>((resolve) => (ready = resolve)),
            release,
        };
        const manager = SlidingSyncManager.instance;
        vi.spyOn(manager, "isActiveFor").mockReturnValue(true);
        const demandRoomState = vi.spyOn(manager, "demandRoomState").mockReturnValue(demand) as unknown as ReturnType<
            typeof vi.fn
        >;
        const settle = vi.fn().mockResolvedValue(undefined);
        const onLoadingChange = vi.fn();
        const loader = new CallMemberLoader(client, room, settle, onLoadingChange);
        return { room, loader, demandRoomState, ready: () => ready(), release, settle, onLoadingChange };
    }

    it("asks the server for the missing members, and stops loading once the call has read them", async () => {
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { loader, demandRoomState, ready, release, settle, onLoadingChange } = setup();

        loader.check();

        expect(demandRoomState).toHaveBeenCalledWith(
            roomId,
            [
                { type: EventType.RoomMember, stateKey: "@alice:server" },
                { type: EventType.RoomMember, stateKey: "@bob:server" },
            ],
            "read",
        );
        expect(loader.loading).toBe(true);
        expect(onLoadingChange).toHaveBeenCalledTimes(1);

        ready();
        await vi.waitFor(() => expect(loader.loading).toBe(false));
        expect(release).toHaveBeenCalled();
        expect(settle).toHaveBeenCalled();
        // The call read the new members before it said it stopped loading.
        expect(settle.mock.invocationCallOrder[0]).toBeLessThan(onLoadingChange.mock.invocationCallOrder[1]);
        loader.dispose();
    });

    it("asks for each person once, even when they turn out not to be in the room", async () => {
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { room, loader, demandRoomState, ready } = setup();
        loader.check();
        ready();
        await vi.waitFor(() => expect(loader.loading).toBe(false));

        // Another call membership event: Alice and Bob are still unknown, Carol is new.
        const carol = callMember("@carol:server", { age: 0 });
        room.currentState.setStateEvents([carol]);
        room.emit(RoomStateEvent.Events, carol, room.currentState, null);

        expect(demandRoomState).toHaveBeenCalledTimes(2);
        expect(demandRoomState).toHaveBeenLastCalledWith(
            roomId,
            [{ type: EventType.RoomMember, stateKey: "@carol:server" }],
            "read",
        );
        loader.dispose();
    });

    it("asks for nothing without sliding sync", () => {
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { loader, demandRoomState } = setup();
        vi.mocked(SlidingSyncManager.instance.isActiveFor).mockReturnValue(false);

        loader.check();

        expect(demandRoomState).not.toHaveBeenCalled();
        expect(loader.loading).toBe(false);
        loader.dispose();
    });
});
