// @vitest-environment happy-dom

import { afterEach, describe, expect, it, type Mock, vi } from "vitest";
import { EventType, MatrixEvent, Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { createTestClient } from "test-utils";

import { CallMemberLoader, callMembersWithoutRoomMembership, RETRY_AFTER_GIVING_UP_MS } from "./CallMemberLoader";
import { SlidingSyncManager } from "../SlidingSyncManager";
import { type RoomStateDemand, RoomStateUnavailableError } from "../sliding-sync/RoomStateDemands";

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
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    /** A demand made by the loader, answered or failed by the test. */
    interface FakeDemand {
        userIds: string[];
        ready: () => void;
        fail: (reason: RoomStateUnavailableError["reason"]) => void;
        release: Mock<() => void>;
    }

    /** The most selectors one room may have asked for at once, open and lingering, as the manager allows. */
    const ROOM_LIMIT = 32;
    /** The most selectors kept asked for after their demands are let go. */
    const LINGER_LIMIT = 16;

    function setup(userIds = ["@alice:server", "@bob:server"]): {
        room: Room;
        loader: CallMemberLoader;
        demandRoomState: ReturnType<typeof vi.fn>;
        demands: FakeDemand[];
        peakSelectors: () => number;
        settle: ReturnType<typeof vi.fn>;
        onLoadingChange: ReturnType<typeof vi.fn>;
    } {
        const client = createTestClient();
        const room = new Room(roomId, client, "@me:server");
        room.currentState.setStateEvents(userIds.map((userId) => callMember(userId, { age: 0 })));
        const demands: FakeDemand[] = [];
        // What the room has asked for: selectors of open demands, and those of released ones, kept for a while.
        const open = new Set<FakeDemand>();
        let lingering: string[] = [];
        let peak = 0;
        const selectorsInUse = (): number => new Set([...lingering, ...[...open].flatMap((d) => d.userIds)]).size;
        const manager = SlidingSyncManager.instance;
        vi.spyOn(manager, "isActiveFor").mockReturnValue(true);
        vi.spyOn(manager, "demandedSelectorsLeft").mockImplementation(() => Math.max(0, ROOM_LIMIT - selectorsInUse()));
        const demandRoomState = vi.spyOn(manager, "demandRoomState").mockImplementation((id, selectors) => {
            let resolve!: () => void;
            let reject!: (error: Error) => void;
            const answer = new Promise<void>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            const demand: FakeDemand = {
                userIds: selectors.map(({ stateKey }) => stateKey!),
                ready: () => resolve(),
                fail: (reason) => reject(new RoomStateUnavailableError(reason, id)),
                release: vi.fn<() => void>(() => {
                    if (!open.delete(demand)) return;
                    lingering = [...lingering.filter((u) => !demand.userIds.includes(u)), ...demand.userIds];
                    lingering = lingering.slice(-LINGER_LIMIT);
                }),
            };
            open.add(demand);
            demands.push(demand);
            peak = Math.max(peak, selectorsInUse());
            const result: RoomStateDemand = {
                roomId: id,
                isReady: () => false,
                whenReady: () => answer,
                release: demand.release,
            };
            return result;
        }) as unknown as ReturnType<typeof vi.fn>;
        const settle = vi.fn().mockResolvedValue(undefined);
        const onLoadingChange = vi.fn();
        const loader = new CallMemberLoader(client, room, settle, onLoadingChange);
        return { room, loader, demandRoomState, demands, peakSelectors: () => peak, settle, onLoadingChange };
    }

    it("asks the server for the missing members, and stops loading once the call has read them", async () => {
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { loader, demandRoomState, demands, settle, onLoadingChange } = setup();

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

        demands[0].ready();
        await vi.waitFor(() => expect(loader.loading).toBe(false));
        expect(demands[0].release).toHaveBeenCalled();
        expect(settle).toHaveBeenCalled();
        // The call read the new members before it said it stopped loading.
        expect(settle.mock.invocationCallOrder[0]).toBeLessThan(onLoadingChange.mock.invocationCallOrder[1]);
        loader.dispose();
    });

    it("asks for each person once, even when they turn out not to be in the room", async () => {
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { room, loader, demandRoomState, demands } = setup();
        loader.check();
        demands[0].ready();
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

    it("keeps loading after a fetch fails, and asks again until the server answers", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { loader, demands, settle, onLoadingChange } = setup();
        loader.check();

        // The wait timed out: the people are still missing, so the call still says it is finding out who is in it.
        demands[0].fail("timeout");
        await vi.advanceTimersByTimeAsync(0);
        expect(loader.loading).toBe(true);
        expect(onLoadingChange).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(2_000);
        expect(demands).toHaveLength(2);
        expect(demands[1].userIds).toEqual(["@alice:server", "@bob:server"]);
        demands[1].ready();
        await vi.advanceTimersByTimeAsync(0);
        expect(loader.loading).toBe(false);
        expect(settle).toHaveBeenCalledTimes(1);
        loader.dispose();
    });

    it("stops loading once its tries give up, and asks again on a later change after a while", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { room, loader, demands, settle, onLoadingChange } = setup();
        loader.check();

        // A wait that timed out, a request cut short by a new connection, one without room for the room's state.
        demands[0].fail("timeout");
        await vi.advanceTimersByTimeAsync(2_000);
        demands[1].fail("released");
        await vi.advanceTimersByTimeAsync(8_000);
        expect(loader.loading).toBe(true);
        demands[2].fail("capacity");
        await vi.advanceTimersByTimeAsync(0);
        // Who is known is shown rather than waiting for ever.
        expect(loader.loading).toBe(false);
        expect(onLoadingChange).toHaveBeenCalledTimes(2);
        expect(settle).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(demands).toHaveLength(3);

        const update = callMember("@alice:server", { age: 0 });
        room.currentState.setStateEvents([update]);
        room.emit(RoomStateEvent.Events, update, room.currentState, null);
        expect(demands).toHaveLength(3);

        // A while later, the call changes again: the people still missing are asked for again.
        now.mockReturnValue(NOW + RETRY_AFTER_GIVING_UP_MS);
        room.emit(RoomStateEvent.Events, update, room.currentState, null);
        expect(demands).toHaveLength(4);
        expect(demands[3].userIds).toEqual(["@alice:server", "@bob:server"]);
        expect(loader.loading).toBe(true);
        loader.dispose();
    });

    it("takes a server that does not serve the room as an answer", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { loader, demands } = setup();
        loader.check();

        demands[0].fail("absent");
        await vi.advanceTimersByTimeAsync(10_000);
        expect(loader.loading).toBe(false);
        expect(demands).toHaveLength(1);
        loader.check();
        expect(demands).toHaveLength(1);
        loader.dispose();
    });

    it("never asks for more of the room's state at once than the room may have", async () => {
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const userIds = Array.from({ length: 40 }, (_, i) => `@person${i}:server`);
        const { loader, demands, peakSelectors } = setup(userIds);
        loader.check();

        // Answer each part as it is asked for.
        for (let answered = 0; answered < demands.length; answered++) {
            demands[answered].ready();
            await vi.waitFor(() => expect(demands.length > answered + 1 || !loader.loading).toBe(true));
        }
        expect(loader.loading).toBe(false);
        expect(demands.flatMap((demand) => demand.userIds).sort()).toEqual([...userIds].sort());
        expect(peakSelectors()).toBeLessThanOrEqual(ROOM_LIMIT);
        loader.dispose();
    });

    it("waits for room while other readers fill the room's state", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { loader, demands } = setup();
        const left = vi.mocked(SlidingSyncManager.instance.demandedSelectorsLeft).mockReturnValue(0);
        loader.check();
        expect(demands).toHaveLength(0);
        expect(loader.loading).toBe(true);

        left.mockReturnValue(ROOM_LIMIT);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(demands).toHaveLength(1);
        expect(demands[0].userIds).toEqual(["@alice:server", "@bob:server"]);
        loader.dispose();
    });

    it("waits for state kept after other fetches to be let go without using up anyone's tries", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const userIds = Array.from({ length: 17 }, (_, i) => `@person${i}:server`);
        const { loader, demands } = setup(userIds);
        // Another reader holds half of the room's state, so only one batch fits at first.
        const left = vi.mocked(SlidingSyncManager.instance.demandedSelectorsLeft).mockReturnValue(16);
        loader.check();
        expect(demands).toHaveLength(1);
        expect(demands[0].userIds).toHaveLength(16);

        // The answered batch stays asked for a while after it is let go, filling the room.
        left.mockReturnValue(0);
        demands[0].ready();
        await vi.advanceTimersByTimeAsync(28_000);
        expect(demands).toHaveLength(1);
        expect(loader.loading).toBe(true);

        // Once it is let go for good, the last person is asked for.
        left.mockReturnValue(32);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(demands).toHaveLength(2);
        expect(demands[1].userIds).toEqual(["@person16:server"]);
        demands[1].ready();
        await vi.waitFor(() => expect(loader.loading).toBe(false));
        loader.dispose();
    });

    it("stops loading when other readers never make room", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { loader, demands } = setup();
        vi.mocked(SlidingSyncManager.instance.demandedSelectorsLeft).mockReturnValue(0);
        loader.check();
        expect(loader.loading).toBe(true);

        await vi.advanceTimersByTimeAsync(40_000);
        expect(demands).toHaveLength(0);
        expect(loader.loading).toBe(false);
        loader.dispose();
    });

    it("asks for the member of a sticky call membership that arrives later", async () => {
        vi.spyOn(Date, "now").mockReturnValue(NOW);
        const { room, loader, demands } = setup([]);
        loader.check();
        expect(demands).toHaveLength(0);

        room._unstable_addStickyEvents([
            new MatrixEvent({
                type: EventType.RTCMembership,
                sender: "@dave:server",
                room_id: roomId,
                event_id: "$sticky-dave",
                origin_server_ts: NOW,
                msc4354_sticky: { duration_ms: 3_600_000 },
                content: {
                    application: { type: "m.call" },
                    slot_id: "m.call#ROOM",
                    member: { device_id: "DAVE", user_id: "@dave:server", id: "dave", membership: "join" },
                    msc4354_sticky_key: "dave",
                },
            } as ConstructorParameters<typeof MatrixEvent>[0]),
        ]);

        expect(demands).toHaveLength(1);
        expect(demands[0].userIds).toEqual(["@dave:server"]);
        expect(loader.loading).toBe(true);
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
