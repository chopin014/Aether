// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientEvent, createClient, EventType, MatrixEvent, Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";

import { type RoomStateDemand } from "../../sliding-sync/RoomStateDemands";
import { CallMemberResolver, type CallMemberResolverSync } from "./CallMemberResolver";

const ROOM_ID = "!voice:example.org";
const VIEWER = "@viewer:example.org";
const ALICE = "@alice:example.org";
const BOB = "@bob:example.org";

function makeCallMemberEvent(
    sender: string,
    deviceId: string,
    opts?: { createdTs?: number; expires?: number; left?: boolean; eventId?: string },
): MatrixEvent {
    const now = Date.now();
    return new MatrixEvent({
        type: EventType.GroupCallMemberPrefix,
        room_id: ROOM_ID,
        sender,
        state_key: `_${sender}_${deviceId}_m.call`,
        event_id: opts?.eventId ?? `$call-${sender}-${deviceId}`,
        origin_server_ts: opts?.createdTs ?? now - 5_000,
        content: opts?.left
            ? {}
            : {
                  application: "m.call",
                  call_id: "",
                  scope: "m.room",
                  device_id: deviceId,
                  created_ts: opts?.createdTs ?? now - 5_000,
                  expires: opts?.expires ?? 600_000,
                  focus_active: { type: "livekit", focus_selection: "oldest_membership" },
                  foci_preferred: [
                      { type: "livekit", livekit_service_url: "https://lk.example.org", livekit_alias: ROOM_ID },
                  ],
              },
    });
}

function makeRoomMemberEvent(userId: string, membership = "join"): MatrixEvent {
    return new MatrixEvent({
        type: EventType.RoomMember,
        room_id: ROOM_ID,
        sender: userId,
        state_key: userId,
        event_id: `$mem-${userId}`,
        origin_server_ts: Date.now() - 60_000,
        content: { membership },
    });
}

interface FakeDemand extends RoomStateDemand {
    resolve: () => void;
    reject: (err: Error) => void;
    released: boolean;
}

function makeDemand(roomId: string, ready = false): FakeDemand {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let isReadyFlag = ready;
    const demand: FakeDemand = {
        roomId,
        released: false,
        isReady: () => isReadyFlag,
        whenReady: () => (isReadyFlag ? Promise.resolve() : promise),
        release: () => {
            demand.released = true;
        },
        resolve: () => {
            isReadyFlag = true;
            resolve();
        },
        reject,
    };
    return demand;
}

describe("CallMemberResolver", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("demands only missing active call senders under sliding sync and resolves after MatrixRTC recalculates", async () => {
        const client = createClient({
            baseUrl: "https://example.org",
            userId: VIEWER,
            deviceId: "DEV",
            accessToken: "t",
        });
        const room = new Room(ROOM_ID, client, VIEWER);
        const now = Date.now();
        room.currentState.setStateEvents([
            makeRoomMemberEvent(VIEWER),
            makeCallMemberEvent(VIEWER, "DEV"),
            makeCallMemberEvent(ALICE, "A1"),
            makeCallMemberEvent(BOB, "B1"),
            // Expired and left events must not be demanded.
            makeCallMemberEvent("@expired:example.org", "E1", { createdTs: now - 1_200_000, expires: 300_000 }),
            makeCallMemberEvent("@left:example.org", "L1", { left: true }),
        ]);
        client.store.storeRoom(room);

        const demands: Array<{
            roomId: string;
            selectors: readonly { type: string; stateKey?: string }[];
            demand: FakeDemand;
        }> = [];
        const sync: CallMemberResolverSync = {
            isActiveFor: (c) => c === client,
            demandRoomState: (roomId, selectors) => {
                const demand = makeDemand(roomId);
                demands.push({ roomId, selectors, demand });
                return demand;
            },
        };

        const onResolved = vi.fn();
        const resolver = new CallMemberResolver(sync);
        const onChange = vi.fn();
        resolver.onChange(ROOM_ID, onChange);

        resolver.start(client, onResolved);

        expect(demands).toHaveLength(1);
        expect(demands[0].roomId).toBe(ROOM_ID);
        expect(demands[0].selectors).toEqual([
            { type: EventType.RoomMember, stateKey: ALICE },
            { type: EventType.RoomMember, stateKey: BOB },
        ]);
        expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(true);
        expect(onChange).toHaveBeenCalledTimes(1);

        // Arriving one member at a time must not tear down and recreate the in-flight demand.
        const aliceMember = makeRoomMemberEvent(ALICE);
        room.currentState.setStateEvents([aliceMember]);
        client.emit(RoomStateEvent.Events, aliceMember, room.currentState, null);
        expect(demands).toHaveLength(1);
        expect(demands[0].demand.released).toBe(false);
        expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(true);

        // Once Bob also arrives, the demand is released and pending clears after MatrixRTC recalculates.
        const bobMember = makeRoomMemberEvent(BOB);
        room.currentState.setStateEvents([bobMember]);
        client.emit(RoomStateEvent.Events, bobMember, room.currentState, null);

        await vi.waitFor(() => expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(false));
        expect(demands[0].demand.released).toBe(true);
        expect(onResolved).toHaveBeenCalledWith(room);
        expect(
            client.matrixRTC
                .getRoomSession(room)
                .memberships.map((m) => m.userId)
                .sort(),
        ).toEqual([ALICE, BOB, VIEWER]);
        expect(onChange).toHaveBeenCalledTimes(2);

        resolver.stop();
    });

    it("settles absent senders without looping when the server answers without them", async () => {
        const client = createClient({
            baseUrl: "https://example.org",
            userId: VIEWER,
            deviceId: "DEV",
            accessToken: "t",
        });
        const room = new Room(ROOM_ID, client, VIEWER);
        room.currentState.setStateEvents([makeCallMemberEvent(ALICE, "A1")]);
        client.store.storeRoom(room);

        const demands: FakeDemand[] = [];
        const sync: CallMemberResolverSync = {
            isActiveFor: () => true,
            demandRoomState: (roomId) => {
                const demand = makeDemand(roomId);
                demands.push(demand);
                return demand;
            },
        };

        const resolver = new CallMemberResolver(sync);
        resolver.start(client);
        expect(demands).toHaveLength(1);
        expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(true);

        // Server answered the demand without returning Alice's m.room.member.
        demands[0].resolve();
        await vi.waitFor(() => expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(false));
        expect(demands[0].released).toBe(true);

        // Re-inspecting with the same call member event must not issue a second demand.
        client.emit(ClientEvent.Room, room);
        expect(demands).toHaveLength(1);
        expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(false);

        resolver.stop();
    });

    it("chunks sliding sync demands into batches of at most 16 selectors", () => {
        const client = createClient({
            baseUrl: "https://example.org",
            userId: VIEWER,
            deviceId: "DEV",
            accessToken: "t",
        });
        const room = new Room(ROOM_ID, client, VIEWER);
        const events: MatrixEvent[] = [];
        for (let i = 0; i < 20; i++) {
            events.push(makeCallMemberEvent(`@user${String(i).padStart(2, "0")}:example.org`, `D${i}`));
        }
        room.currentState.setStateEvents(events);
        client.store.storeRoom(room);

        const batches: number[] = [];
        const sync: CallMemberResolverSync = {
            isActiveFor: () => true,
            demandRoomState: (roomId, selectors) => {
                batches.push(selectors.length);
                return makeDemand(roomId);
            },
        };

        const resolver = new CallMemberResolver(sync);
        resolver.start(client);
        expect(batches).toEqual([16, 4]);
        resolver.stop();
    });

    it("falls back to loadMembersIfNeeded under regular sync and releases pending state on completion", async () => {
        const client = createClient({
            baseUrl: "https://example.org",
            userId: VIEWER,
            deviceId: "DEV",
            accessToken: "t",
        });
        const room = new Room(ROOM_ID, client, VIEWER);
        room.currentState.setStateEvents([makeCallMemberEvent(ALICE, "A1")]);
        client.store.storeRoom(room);

        const { promise, resolve } = Promise.withResolvers<boolean>();
        const loadSpy = vi.spyOn(room, "loadMembersIfNeeded").mockReturnValue(promise);

        const sync: CallMemberResolverSync = {
            isActiveFor: () => false,
            demandRoomState: vi.fn(),
        };

        const resolver = new CallMemberResolver(sync);
        resolver.start(client);
        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(sync.demandRoomState).not.toHaveBeenCalled();
        expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(true);

        room.currentState.setStateEvents([makeRoomMemberEvent(ALICE)]);
        resolve(true);
        await vi.waitFor(() => expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(false));
        resolver.stop();
    });

    it("releases demands and notifies listeners when an unresolved call membership expires", async () => {
        vi.useFakeTimers();
        const client = createClient({
            baseUrl: "https://example.org",
            userId: VIEWER,
            deviceId: "DEV",
            accessToken: "t",
        });
        const room = new Room(ROOM_ID, client, VIEWER);
        room.currentState.setStateEvents([makeCallMemberEvent(ALICE, "A1", { createdTs: Date.now(), expires: 1_000 })]);
        client.store.storeRoom(room);

        const demands: FakeDemand[] = [];
        const sync: CallMemberResolverSync = {
            isActiveFor: () => true,
            demandRoomState: (roomId) => {
                const demand = makeDemand(roomId);
                demands.push(demand);
                return demand;
            },
        };

        const resolver = new CallMemberResolver(sync);
        resolver.start(client);
        expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(true);

        await vi.advanceTimersByTimeAsync(1_100);
        expect(demands[0].released).toBe(true);
        expect(resolver.hasUnresolvedMembers(ROOM_ID)).toBe(false);
        resolver.stop();
    });
});
