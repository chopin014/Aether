// @vitest-environment happy-dom

import "fake-indexeddb/auto";

import EventEmitter from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventType, type MatrixClient } from "matrix-js-sdk/src/matrix";
import {
    type MSC3575List,
    type MSC3575RoomData,
    type MSC3575SlidingSyncResponse,
    type SlidingSync,
    SlidingSyncEvent,
    type SlidingSyncSentRequest,
    SlidingSyncState,
} from "matrix-js-sdk/src/sliding-sync";

import {
    answeredLists,
    CheckpointResponses,
    type MembershipHandlers,
    mergeProfiles,
    RESTORE_STALL_MS,
} from "./CheckpointResponses";
import { type ResumeContext } from "./ResumeCheckpoint";
import { ResumeSession } from "./ResumeSession";
import { MissingSavedRoomsError } from "./MissingSavedRoomsError";
import { SlidingSyncCache } from "./SlidingSyncCache";

const userId = "@alice:example.org";
const deviceId = "DEVICE";
const peer = "@bob:example.org";
const general = "!general:example.org";
const random = "!random:example.org";

const context: ResumeContext = {
    baseUrl: "https://example.org",
    sessionNonce: "nonce",
    deviceKeyFingerprint: "keys",
    shape: "shape",
    conn_id: "aether-resume-v1",
};

const NAMES = ["recent", "spaces", "invites", "favourites", "dms", "untagged"];

/** The six lists as a covering request sends them. */
const coveringLists = (end = 399): Record<string, MSC3575List> =>
    Object.fromEntries(NAMES.map((name) => [name, { ranges: [[0, name === "recent" ? 19 : end]] } as MSC3575List]));

/** The lists of the first request of a fresh connection, before they grow to the account. */
const bootstrapLists = (): Record<string, MSC3575List> =>
    Object.fromEntries(NAMES.map((name) => [name, { ranges: [[0, 0]] } as MSC3575List]));

const counts = (count = 2): MSC3575SlidingSyncResponse["lists"] =>
    Object.fromEntries(NAMES.map((name) => [name, { count: name === "invites" ? 0 : count }])) as never;

const message = (id: string) => ({
    type: EventType.RoomMessage,
    event_id: id,
    sender: peer,
    origin_server_ts: 1,
    content: { msgtype: "m.text", body: id },
});

const room = (fields: Partial<MSC3575RoomData> = {}): MSC3575RoomData =>
    ({
        name: "Room",
        initial: true,
        required_state: [],
        timeline: [message(`$m-${Math.random()}`)],
        ...fields,
    }) as never;

/** A sliding sync connection that answers for itself: the test drives each response through its lifecycle. */
class FakeSlidingSync extends EventEmitter {
    public readonly sent = new Map<MSC3575SlidingSyncResponse, SlidingSyncSentRequest>();
    public restoreSavedRooms = vi.fn(async (_roomIds: string[]): Promise<void> => {});

    public getRequestForResponse(response: MSC3575SlidingSyncResponse): SlidingSyncSentRequest | undefined {
        return this.sent.get(response);
    }
}

describe("CheckpointResponses", () => {
    let sync: FakeSlidingSync;
    let cache: SlidingSyncCache;
    let client: MatrixClient;
    let joined: string[];
    let session: ResumeSession;
    let responses: CheckpointResponses;
    let membership: Record<"onGone" | "onReconciled" | "holdRooms", ReturnType<typeof vi.fn>>;
    // Holds on what is worked out from every room, started and ended.
    let holds: { started: number; ended: number };
    let invited: Set<string>;

    /** Apply a response as the connection would, then commit it. */
    async function respond(
        response: Partial<MSC3575SlidingSyncResponse> & { pos: string },
        sent: Partial<SlidingSyncSentRequest> = {},
    ): Promise<MSC3575SlidingSyncResponse> {
        const full = { lists: counts(), rooms: {}, extensions: {}, ...response } as MSC3575SlidingSyncResponse;
        sync.sent.set(full, { lists: coveringLists(), shape: context.shape, roomSubscriptions: new Map(), ...sent });
        sync.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.RequestFinished, full);
        for (const [roomId, data] of Object.entries(full.rooms)) cache.observeRoomData(roomId, data);
        sync.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.Complete, full);
        await responses.checkpoint(full);
        return full;
    }

    async function saved(): Promise<SlidingSyncCache> {
        const next = new SlidingSyncCache(userId, deviceId);
        await next.adopt(context);
        return next;
    }

    beforeEach(async () => {
        session = ResumeSession.resetForTests();
        vi.spyOn(session, "isOwner", "get").mockReturnValue(true);
        sync = new FakeSlidingSync();
        joined = [general, random];
        invited = new Set();
        client = {
            getSafeUserId: () => userId,
            getJoinedRooms: vi.fn(async () => ({ joined_rooms: [...joined] })),
            getRoom: (roomId: string) => ({ getMyMembership: () => (invited.has(roomId) ? "invite" : "join") }),
        } as unknown as MatrixClient;
        holds = { started: 0, ended: 0 };
        membership = {
            onGone: vi.fn((roomIds: string[]) => cache.forgetRooms(roomIds)),
            onReconciled: vi.fn(),
            holdRooms: vi.fn(() => {
                holds.started++;
                return () => holds.ended++;
            }),
        };
        cache = new SlidingSyncCache(userId, deviceId);
        await cache.adopt(context);
        responses = new CheckpointResponses(
            client,
            sync as unknown as SlidingSync,
            cache,
            context,
            session.generation,
            membership as unknown as MembershipHandlers,
        );
    });

    afterEach(async () => {
        responses.detach();
        vi.restoreAllMocks();
        ResumeSession.resetForTests();
        await SlidingSyncCache.deleteAll();
    });

    it("starts the connection from the saved position, or a new one, under the context's connection", () => {
        expect(responses.resume("saved")).toMatchObject({ pos: "saved", connId: context.conn_id, shape: "shape" });
        expect(responses.resume(undefined).pos).toBeUndefined();
    });

    it("earns one complete base once a fresh connection covers the account", async () => {
        // The first request asks only for the first room of each list: nothing is saved as a position yet.
        await respond({ pos: "p1", rooms: { [general]: room() } }, { lists: bootstrapLists() });
        expect(cache.checkpoint).toBeUndefined();
        expect(client.getJoinedRooms).not.toHaveBeenCalled();

        await respond({ pos: "p2", rooms: { [random]: room() } });
        expect(cache.checkpoint).toMatchObject({ pos: "p2", conn_id: context.conn_id });
        expect(cache.checkpoint?.lists.dms).toEqual({ ranges: [[0, 399]], count: 2 });
        expect([...cache.checkpoint!.roomIds].sort()).toEqual([general, random].sort());
        await cache.dispose();
        const next = await saved();
        expect(next.checkpoint?.pos).toBe("p2");
        await next.dispose();
    });

    it("saves the account data, receipts and profiles the server sent with the response", async () => {
        await respond({
            pos: "p1",
            rooms: { [general]: room({ timeline: [message("$read")] }), [random]: room() },
            extensions: {
                "account_data": {
                    global: [{ type: "org.example.setting", content: { on: true } }, { content: {} }],
                    rooms: { [general]: [{ type: "m.fully_read", content: { event_id: "$read" } }] },
                },
                "receipts": {
                    rooms: {
                        [general]: {
                            type: EventType.Receipt,
                            content: { $read: { "m.read": { [peer]: { ts: 5 } } } },
                        },
                    },
                },
                "org.matrix.msc4262.profiles": { users: { [peer]: { updated: { displayname: "Bob" } } } },
            },
        });
        expect(cache.checkpoint?.pos).toBe("p1");
        await cache.dispose();
        const next = await saved();
        const snapshot = await next.load().catch(() => null);
        expect(snapshot).toBeNull(); // Adopted once already.
        expect(next.restoredProfiles.get(peer)).toEqual({ displayname: "Bob" });
        await next.dispose();
        const shown = new SlidingSyncCache(userId, deviceId);
        const rows = (await shown.adopt(context))!;
        expect(rows.accountData?.map((event) => event.type)).toEqual(["org.example.setting"]);
        expect(rows.roomAccountData?.[general]?.map((event) => event.type)).toEqual(["m.fully_read"]);
        expect(rows.receipts?.[general]).toMatchObject({ content: { $read: { "m.read": { [peer]: { ts: 5 } } } } });
        await shown.dispose();
    });

    it("keeps a profile projection across responses, nulling removed fields and dropping users sent as null", async () => {
        const profiles = "org.matrix.msc4262.profiles";
        await respond({
            pos: "p1",
            rooms: { [general]: room(), [random]: room() },
            extensions: { [profiles]: { users: { [peer]: { updated: { displayname: "Bob", status: "away" } } } } },
        });
        await respond({
            pos: "p2",
            extensions: {
                [profiles]: {
                    users: { [peer]: { removed: ["status"] }, "@carol:example.org": { updated: { displayname: "C" } } },
                },
            },
        });
        await respond({ pos: "p3", extensions: { [profiles]: { users: { "@carol:example.org": null } } } });
        await cache.dispose();
        const next = await saved();
        expect([...next.restoredProfiles]).toEqual([[peer, { displayname: "Bob", status: null }]]);
        await next.dispose();
    });

    it("does not save a position while the rows kept differ from the rooms the user is in", async () => {
        joined = [general, random, "!missing:example.org"];
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
        expect(cache.checkpoint).toBeUndefined();
        // A fresh connection has no saved base to drop: starting afresh again would not help.
        await expect(respond({ pos: "p2" })).resolves.toBeDefined();
        expect(cache.checkpoint).toBeUndefined();
    });

    it("drops saved rows of rooms the user left while away within the response, then saves the base", async () => {
        const left = "!left:example.org";
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room(), [left]: room() } });
        expect(membership.onGone).toHaveBeenCalledWith([left]);
        expect(cache.checkpoint).toMatchObject({ pos: "p1" });
        expect([...cache.checkpoint!.roomIds].sort()).toEqual([general, random].sort());
        expect(membership.onReconciled).toHaveBeenLastCalledWith(new Set(joined));
    });

    it("leaves an invite for the server to report", async () => {
        const invite = "!invite:example.org";
        invited.add(invite);
        cache.observeRoomData(invite, room());
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
        expect(membership.onGone).not.toHaveBeenCalled();
        expect(cache.checkpoint).toBeUndefined();
    });

    it("lets joined rooms wait beyond growing lists only on top of a committed base", async () => {
        joined = [general, random, "!beyond:example.org"];
        // Growing lists, before any base: nothing to build on, so membership is not checked.
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } }, { lists: coveringLists(0) });
        expect(cache.checkpoint).toBeUndefined();
        expect(membership.onReconciled).not.toHaveBeenCalled();

        // A base committed while the account was smaller...
        joined = [general, random];
        await respond({ pos: "p2" });
        expect(cache.checkpoint?.pos).toBe("p2");
        // ...then a room joined beyond the lists, which are growing towards it.
        joined = [general, random, "!beyond:example.org"];
        const grown = { ...counts(), untagged: { count: 3 } } as MSC3575SlidingSyncResponse["lists"];
        await respond({ pos: "p3", lists: grown }, { lists: coveringLists(1) });
        expect(cache.checkpoint).toMatchObject({ pos: "p3" });
        expect(cache.checkpoint?.lists.untagged).toEqual({ ranges: [[0, 1]], count: 3 });
    });

    it("does not save a position when the user's rooms could not be checked", async () => {
        vi.mocked(client.getJoinedRooms).mockRejectedValue(new Error("offline"));
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
        expect(cache.checkpoint).toBeUndefined();
    });

    it("does not save a position for an answer missing a list's count", async () => {
        const lists = counts();
        delete (lists as Record<string, unknown>).dms;
        await respond({ pos: "p1", lists, rooms: { [general]: room(), [random]: room() } });
        expect(cache.checkpoint).toBeUndefined();
        expect(client.getJoinedRooms).not.toHaveBeenCalled();
    });

    it("asks for the user's rooms again only when a response may have changed them", async () => {
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
        await respond({ pos: "p2", rooms: { [general]: room({ initial: false, timeline: [message("$new")] }) } });
        expect(client.getJoinedRooms).toHaveBeenCalledTimes(1);
        expect(cache.checkpoint?.pos).toBe("p2");

        joined = [general];
        const leave = {
            type: EventType.RoomMember,
            state_key: userId,
            sender: userId,
            event_id: "$leave",
            origin_server_ts: 2,
            content: { membership: "leave" },
        };
        await respond({ pos: "p3", rooms: { [random]: room({ initial: false, timeline: [leave as never] }) } });
        expect(client.getJoinedRooms).toHaveBeenCalledTimes(2);
        // The left room's row went with the leave, so the base is complete without it.
        expect(cache.checkpoint).toMatchObject({ pos: "p3", roomIds: [general] });
    });

    it("never acknowledges a response asked with another request shape", async () => {
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
        await expect(respond({ pos: "p2" }, { shape: "other" })).rejects.toThrow("shape changed");
        expect(cache.checkpoint?.pos).toBe("p1");
    });

    it("never acknowledges a response once this window no longer owns resume", async () => {
        vi.spyOn(session, "isOwner", "get").mockReturnValue(false);
        await expect(respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } })).rejects.toThrow(
            "ownership lost",
        );
        expect(cache.checkpoint).toBeUndefined();
    });

    it("never acknowledges a response from before the session was fenced", async () => {
        session.retire();
        await expect(respond({ pos: "p1" })).rejects.toThrow("ownership lost");
    });

    it("never acknowledges a response committed after this window stopped owning resume", async () => {
        const commit = cache.commitResponse.bind(cache);
        vi.spyOn(cache, "commitResponse").mockImplementation(async (...args) => {
            await commit(...args);
            // Such as a takeover while the transaction ran.
            session.retire();
        });
        await expect(respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } })).rejects.toThrow(
            "ownership lost",
        );
    });

    it("never acknowledges a response it could not save", async () => {
        vi.spyOn(cache, "commitResponse").mockRejectedValue(new Error("quota"));
        await expect(respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } })).rejects.toThrow("quota");
    });

    describe("shows saved rooms as confirmed only once the response confirming them is saved", () => {
        it("after the commit", async () => {
            let savedWhenTold: string | undefined;
            membership.onReconciled.mockImplementation(() => (savedWhenTold = cache.checkpoint?.pos));
            await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
            expect(membership.onReconciled).toHaveBeenCalledWith(new Set(joined));
            expect(savedWhenTold).toBe("p1");
        });

        it("not when the commit fails", async () => {
            vi.spyOn(cache, "commitResponse").mockRejectedValue(new Error("quota"));
            await expect(respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } })).rejects.toThrow();
            expect(membership.onReconciled).not.toHaveBeenCalled();
        });

        it("not when this window stopped owning resume during the commit", async () => {
            const commit = cache.commitResponse.bind(cache);
            vi.spyOn(cache, "commitResponse").mockImplementation(async (...args) => {
                await commit(...args);
                session.retire();
            });
            await expect(respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } })).rejects.toThrow();
            expect(membership.onReconciled).not.toHaveBeenCalled();
        });

        it("not when the connection stopped during the commit", async () => {
            const commit = cache.commitResponse.bind(cache);
            vi.spyOn(cache, "commitResponse").mockImplementation(async (...args) => {
                await commit(...args);
                // Stopping a connection drops its lifecycle listeners.
                sync.removeAllListeners(SlidingSyncEvent.Lifecycle);
            });
            await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
            expect(membership.onReconciled).not.toHaveBeenCalled();
        });
    });

    it("never acknowledges a response it was not told about", async () => {
        await expect(responses.checkpoint({ pos: "p1" } as MSC3575SlidingSyncResponse)).rejects.toThrow("not begun");
        const begun = { pos: "p2", lists: counts(), rooms: {}, extensions: {} } as MSC3575SlidingSyncResponse;
        sync.sent.set(begun, { lists: coveringLists(), shape: context.shape, roomSubscriptions: new Map() });
        sync.emit(SlidingSyncEvent.Lifecycle, SlidingSyncState.RequestFinished, begun);
        await expect(responses.checkpoint({ ...begun })).rejects.toThrow("not begun");
    });

    it("keeps the commit as work a window taking over waits for", async () => {
        const track = vi.spyOn(session, "trackOwnedWork");
        await respond({ pos: "p1", rooms: { [general]: room(), [random]: room() } });
        expect(track).toHaveBeenCalledWith(expect.any(Promise));
    });

    describe("resuming from a saved position", () => {
        beforeEach(() => {
            vi.spyOn(cache, "restoredRoomIds", "get").mockReturnValue(new Set([general, random]));
            // The saved rows the connection builds on.
            cache.observeRoomData(general, room());
            cache.observeRoomData(random, room());
            responses.resume("saved");
        });

        it("starts afresh when the lists cover the account and a joined room has no saved row twice in a row", async () => {
            const missing = "!missing:example.org";
            joined = [general, random, missing];
            // Missing once: it may have been joined just before the server was asked.
            await expect(respond({ pos: "p2" })).resolves.toBeDefined();
            expect(cache.checkpoint?.pos).not.toBe("p2");
            // Missing again: the server considers it unchanged, so it never sends it.
            const failed = respond({ pos: "p3" });
            await expect(failed).rejects.toThrow(MissingSavedRoomsError);
            await expect(failed).rejects.toMatchObject({ roomIds: [missing] });
            expect(cache.checkpoint?.pos).not.toBe("p3");
            expect(membership.onReconciled).not.toHaveBeenCalled();
        });

        it("goes on when a joined room missing once arrives with the next response", async () => {
            const joinedNow = "!joined-now:example.org";
            joined = [general, random, joinedNow];
            await respond({ pos: "p2" });
            await expect(respond({ pos: "p3", rooms: { [joinedNow]: room() } })).resolves.toBeDefined();
            expect(cache.checkpoint).toMatchObject({ pos: "p3" });
        });

        it("acknowledges its first response only once every saved room is restored, and not when one fails", async () => {
            const restored = Promise.withResolvers<void>();
            sync.restoreSavedRooms.mockReturnValue(restored.promise);
            // An empty response: the saved rooms it builds on may still be restoring in the background.
            let acknowledged = false;
            const committing = respond({ pos: "p2" }).then(() => (acknowledged = true));
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(acknowledged).toBe(false);
            expect(sync.restoreSavedRooms).toHaveBeenCalledWith([general, random]);

            restored.reject(new Error("could not apply a saved room"));
            await expect(committing).rejects.toThrow("could not apply a saved room");
            expect(cache.checkpoint?.pos).not.toBe("p2");
        });

        it("acknowledges its first response once the saved rooms are restored, joining them only once", async () => {
            await expect(respond({ pos: "p2" })).resolves.toBeDefined();
            const joins = sync.restoreSavedRooms.mock.calls.length;
            expect(joins).toBeGreaterThan(0);
            await expect(respond({ pos: "p3" })).resolves.toBeDefined();
            expect(sync.restoreSavedRooms).toHaveBeenCalledTimes(joins);
        });

        it("lets other work run while many saved rooms are joined, with what depends on every room held", async () => {
            const rooms = Array.from({ length: 200 }, (_, i) => `!room${i}:example.org`);
            vi.spyOn(cache, "restoredRoomIds", "get").mockReturnValue(new Set(rooms));
            // Like the SDK: applying a room is work on the main thread that itself lets nothing else in.
            const applied = new Set<string>();
            sync.restoreSavedRooms.mockImplementation(async (roomIds: string[]) => {
                for (const roomId of roomIds) {
                    if (applied.has(roomId)) continue;
                    applied.add(roomId);
                    const until = performance.now() + 0.5;
                    while (performance.now() < until);
                }
            });
            // How many rooms were applied each time a timer, standing for input or drawing, got to run.
            const seen: number[] = [];
            const timer = setInterval(() => seen.push(applied.size), 0);
            try {
                await expect(respond({ pos: "p2" })).resolves.toBeDefined();
            } finally {
                clearInterval(timer);
            }

            expect(applied.size).toBe(rooms.length);
            expect(seen.filter((count) => count > 0 && count < rooms.length).length).toBeGreaterThan(2);
            // One hold spans many batches of rooms, and none is left behind.
            expect(holds.started).toBeGreaterThan(0);
            expect(holds.started).toBeLessThan(10);
            expect(holds.ended).toBe(holds.started);
        });

        it("lets what the response brought be drawn before joining saved rooms", async () => {
            const order: string[] = [];
            vi.spyOn(cache, "restoredRoomIds", "get").mockReturnValue(new Set([general]));
            sync.restoreSavedRooms.mockImplementation(async () => {
                order.push("joined");
            });
            const responding = respond({ pos: "p2" });
            // As a view following the response would.
            setTimeout(() => order.push("shown"), 0);
            await responding;
            expect(order[0]).toBe("shown");
            expect(order).toContain("joined");
        });

        it("ends its hold when a saved room fails to restore", async () => {
            sync.restoreSavedRooms.mockRejectedValue(new Error("could not apply a saved room"));
            await expect(respond({ pos: "p2" })).rejects.toThrow("could not apply a saved room");
            expect(holds).toEqual({ started: 1, ended: 1 });
        });

        it("keeps waiting while saved rooms restored one after another each finish within the stall time", async () => {
            const rooms = Array.from({ length: 10 }, (_, i) => `!room${i}:example.org`);
            vi.spyOn(cache, "restoredRoomIds", "get").mockReturnValue(new Set(rooms));
            // Like the SDK: rooms are applied in turn, each taking a sixth of the stall time, and a room asked for
            // again joins the restore already under way.
            const restores = new Map<string, Promise<void>>();
            let previous = Promise.resolve();
            const restoreOf = (roomId: string): Promise<void> => {
                let restore = restores.get(roomId);
                if (!restore) {
                    restore = previous.then(
                        () => new Promise<void>((resolve) => setTimeout(resolve, RESTORE_STALL_MS / 6)),
                    );
                    previous = restore;
                    restores.set(roomId, restore);
                }
                return restore;
            };
            sync.restoreSavedRooms.mockImplementation(async (roomIds: string[]) => {
                for (const roomId of roomIds) await restoreOf(roomId);
            });
            const commitResponse = vi.spyOn(cache, "commitResponse");
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            let committing: Promise<unknown>;
            try {
                committing = respond({ pos: "p2" });
                // Ten rooms in turn take longer than the stall time in all, but each finishes well within it.
                await vi.advanceTimersByTimeAsync((RESTORE_STALL_MS / 6) * 10 + 1000);
            } finally {
                vi.useRealTimers();
            }
            // Saving the response needs real time.
            await expect(committing).resolves.toBeDefined();
            expect(commitResponse).toHaveBeenCalledWith(expect.any(Number), expect.objectContaining({ pos: "p2" }));
        });

        it("never acknowledges its first response once the connection stopped while saved rooms were restored", async () => {
            sync.restoreSavedRooms.mockImplementation(async () => {
                // Stopping a connection drops its lifecycle listeners.
                sync.removeAllListeners(SlidingSyncEvent.Lifecycle);
            });
            await expect(respond({ pos: "p2" })).rejects.toThrow("stopped while saved rooms were restored");
            expect(cache.checkpoint?.pos).not.toBe("p2");
        });

        it("gives its first response up, unacknowledged, once saved rooms make no restore progress for a while", async () => {
            const rooms = Array.from({ length: 10 }, (_, i) => `!room${i}:example.org`);
            vi.spyOn(cache, "restoredRoomIds", "get").mockReturnValue(new Set(rooms));
            // Every room restores after a while but the last, such as one whose decryption never ends.
            const restores = new Map<string, Promise<void>>();
            const restoreOf = (roomId: string): Promise<void> => {
                let restore = restores.get(roomId);
                if (!restore) {
                    restore = new Promise<void>((resolve) => {
                        if (roomId !== rooms[9]) setTimeout(resolve, RESTORE_STALL_MS - 1000);
                    });
                    restores.set(roomId, restore);
                }
                return restore;
            };
            sync.restoreSavedRooms.mockImplementation(async (roomIds: string[]) => {
                await Promise.all(roomIds.map(restoreOf));
            });
            const commitResponse = vi.spyOn(cache, "commitResponse");
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            // Every room is already restoring in the background when the response arrives.
            for (const roomId of rooms) void restoreOf(roomId);
            try {
                let outcome: unknown;
                void respond({ pos: "p2" }).then(
                    () => (outcome = "acknowledged"),
                    (error) => (outcome = error),
                );
                // Restoring makes progress: the first rooms finish, so the wait goes on for the rest.
                await vi.advanceTimersByTimeAsync(RESTORE_STALL_MS + 1000);
                expect(outcome).toBeUndefined();
                // Then nothing finishes for the whole stall time.
                await vi.advanceTimersByTimeAsync(RESTORE_STALL_MS + 1000);
                expect(outcome).toBeInstanceOf(Error);
                expect((outcome as Error).message).toMatch("no restore progress");
                expect(commitResponse).not.toHaveBeenCalled();
                expect(cache.checkpoint?.pos).not.toBe("p2");
            } finally {
                vi.useRealTimers();
            }
        });

        it("lets ownership go once the connection stops while a saved room's restore never settles", async () => {
            // This window owns resume.
            vi.stubGlobal("navigator", {
                ...navigator,
                locks: { request: (_name: string, _options: unknown, callback: () => Promise<void>) => callback() },
            });
            try {
                await session.acquire(() => true);
                responses.detach();
                responses = new CheckpointResponses(
                    client,
                    sync as unknown as SlidingSync,
                    cache,
                    context,
                    session.generation,
                    membership as unknown as MembershipHandlers,
                );
                responses.resume("saved");
                sync.restoreSavedRooms.mockReturnValue(new Promise<void>(() => {}));
                const committing = respond({ pos: "p2" }).catch((error: Error) => error.message);
                await new Promise((resolve) => setTimeout(resolve, 20));
                // A takeover lets the connection go, then gives ownership up.
                responses.detach();
                const releasing = session.release().then(() => "released");
                await expect(committing).resolves.toMatch("stopped while saved rooms were restored");
                const timeout = new Promise((resolve) => setTimeout(() => resolve("still held"), 100));
                await expect(Promise.race([releasing, timeout])).resolves.toBe("released");
            } finally {
                vi.unstubAllGlobals();
            }
        });
    });

    it("declines a position while the user has an invite", async () => {
        const invited = { ...counts(), invites: { count: 1 } } as MSC3575SlidingSyncResponse["lists"];
        await respond({ pos: "p1", lists: invited, rooms: { [general]: room(), [random]: room() } });
        expect(cache.checkpoint).toBeUndefined();
        await respond({
            pos: "p2",
            rooms: { "!invite:example.org": { invite_state: [], timeline: [], required_state: [] } as never },
        });
        expect(cache.checkpoint).toBeUndefined();
    });

    it("declines a position while sticky events the server sent are alive", async () => {
        await respond({
            pos: "p1",
            rooms: { [general]: room(), [random]: room() },
            extensions: {
                "org.matrix.msc4354.sticky_events": {
                    rooms: { [general]: { events: [{ unsigned: { msc4354_sticky_duration_ttl_ms: 60_000 } }] } },
                },
            },
        });
        expect(cache.checkpoint).toBeUndefined();
    });
});

describe("answeredLists", () => {
    it("pairs each ordinary list's ranges as sent with its answered count, ignoring others", () => {
        const sent: Record<string, MSC3575List> = { ...coveringLists(99), search: { ranges: [[0, 9]] } };
        const { lists, complete } = answeredLists(sent, { lists: counts(50) } as MSC3575SlidingSyncResponse);
        expect(complete).toBe(true);
        expect(Object.keys(lists).sort()).toEqual([...NAMES].sort());
        expect(lists.spaces).toEqual({ ranges: [[0, 99]], count: 50 });
        // A copy: a later change to the sent request is never saved.
        expect(lists.spaces.ranges[0]).not.toBe(sent.spaces.ranges[0]);
    });

    it("leaves out a list without an answered count, and says the answer is incomplete", () => {
        const response = { lists: { ...counts(), dms: {} } } as unknown as MSC3575SlidingSyncResponse;
        const { lists, complete } = answeredLists(coveringLists(), response);
        expect(complete).toBe(false);
        expect(lists.dms).toBeUndefined();
        expect(lists.recent).toBeDefined();
    });

    it("is incomplete without the request it answers", () => {
        expect(answeredLists(undefined, { lists: counts() } as MSC3575SlidingSyncResponse)).toEqual({
            lists: {},
            complete: false,
        });
    });
});

describe("mergeProfiles", () => {
    it("changes nothing for an empty or missing extension", () => {
        expect(mergeProfiles(new Map(), undefined)).toBeUndefined();
        expect(mergeProfiles(new Map(), {})).toBeUndefined();
    });

    it("merges into a copy, as the client stores profile updates", () => {
        const current = new Map([[peer, { displayname: "Bob", avatar_url: "mxc://a" }]]);
        const merged = mergeProfiles(current, {
            [peer]: { updated: { displayname: "Robert" }, removed: ["avatar_url"] },
            "@carol:example.org": { updated: { displayname: "Carol" } },
        })!;
        expect(merged).not.toBe(current);
        expect(current.get(peer)).toEqual({ displayname: "Bob", avatar_url: "mxc://a" });
        expect(merged.get(peer)).toEqual({ displayname: "Robert", avatar_url: null });
        expect(merged.get("@carol:example.org")).toEqual({ displayname: "Carol" });
        expect(mergeProfiles(merged, { [peer]: null })!.has(peer)).toBe(false);
    });
});
