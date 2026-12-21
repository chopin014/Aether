// @vitest-environment happy-dom

import "fake-indexeddb/auto";

import { afterEach, describe, expect, it, vi } from "vitest";
import { EventType, MatrixEvent } from "matrix-js-sdk/src/matrix";
import { type MSC3575RoomData, type SlidingSyncSnapshot } from "matrix-js-sdk/src/sliding-sync";

import { SlidingSyncCache } from "./SlidingSyncCache";
import { type SavedEvent, type SavedLedger } from "./notification-counts/RoomCountLedger";

const userId = "@alice:example.org";
const deviceId = "DEVICE";
const roomId = "!room:example.org";

type TimelineEvent = NonNullable<MSC3575RoomData["timeline"]>[number];

const message = (id: string, ts = 1): TimelineEvent => ({
    type: EventType.RoomMessage,
    event_id: id,
    sender: "@bob:example.org",
    origin_server_ts: ts,
    content: { msgtype: "m.text", body: id },
});

const member = (membership: string): TimelineEvent => ({
    type: EventType.RoomMember,
    state_key: userId,
    event_id: `$member-${membership}`,
    sender: userId,
    origin_server_ts: 1,
    content: { membership },
});

const roomName = (name: string, id = `$name-${name}`): TimelineEvent => ({
    type: EventType.RoomName,
    state_key: "",
    event_id: id,
    sender: userId,
    origin_server_ts: 1,
    content: { name },
});

const data = (fields: Partial<MSC3575RoomData>): MSC3575RoomData =>
    ({ name: "Room", required_state: [], timeline: [], ...fields }) as MSC3575RoomData;

/** Write the first cache, then read it back with a second one, as the next start would. */
async function reopen(cache: SlidingSyncCache): Promise<SlidingSyncCache> {
    await cache.flush();
    await cache.dispose();
    return new SlidingSyncCache(userId, deviceId);
}

describe("SlidingSyncCache", () => {
    afterEach(async () => {
        await SlidingSyncCache.deleteAll();
    });

    it("has nothing to show before anything was saved", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        await expect(cache.load()).resolves.toBeNull();
        expect(cache.restoredRoomIds.size).toBe(0);
        await cache.dispose();
    });

    it("saves what the server said about a room and returns it as the SDK restores it", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(
            roomId,
            data({
                name: "General",
                initial: true,
                limited: true,
                prev_batch: "token",
                notification_count: 3,
                bump_stamp: 7,
                required_state: [member("join") as never, roomName("General") as never],
                timeline: [message("$a"), message("$b")],
            }),
        );
        // A later incremental update appends, and a renaming state event in the timeline updates the state.
        cache.observeRoomData(
            roomId,
            data({ timeline: [message("$b"), message("$c"), roomName("Lounge", "$rename")] }),
        );

        const next = await reopen(cache);
        const snapshot = (await next.load())!;
        const room = snapshot.rooms[roomId];
        expect(room.timeline.map((event) => event.event_id)).toEqual(["$a", "$b", "$c", "$rename"]);
        expect(room.prev_batch).toBe("token");
        expect(room.limited).toBe(true);
        expect(room.notification_count).toBe(3);
        expect(room.bump_stamp).toBe(7);
        const names = room.required_state.filter((event) => event.type === EventType.RoomName);
        expect(names.map((event) => event.content.name)).toEqual(["Lounge"]);
        expect(next.restoredRoomIds).toEqual(new Set([roomId]));
    });

    it("replaces the kept events with a fresh view, and forgets the token when it no longer points before them", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ limited: true, prev_batch: "old", timeline: [message("$a")] }));
        cache.observeRoomData(roomId, data({ limited: true, prev_batch: "new", timeline: [message("$x")] }));
        let snapshot = (await (await reopen(cache)).load())!;
        expect(snapshot.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$x"]);
        expect(snapshot.rooms[roomId].prev_batch).toBe("new");

        const busy = new SlidingSyncCache(userId, deviceId);
        await busy.load();
        busy.observeRoomData(roomId, data({ timeline: Array.from({ length: 40 }, (_, i) => message(`$m${i}`)) }));
        snapshot = (await (await reopen(busy)).load())!;
        expect(snapshot.rooms[roomId].timeline).toHaveLength(30);
        expect(snapshot.rooms[roomId].timeline.at(-1)?.event_id).toBe("$m39");
        expect(snapshot.rooms[roomId].prev_batch).toBeUndefined();
        expect(snapshot.rooms[roomId].limited).toBe(false);
    });

    it("keeps no invites, keeps a room once it is joined, and drops rooms the user left", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ invite_state: [member("invite") as never] }));
        cache.observeRoomData("!left:example.org", data({ required_state: [member("join") as never] }));
        cache.observeRoomData("!left:example.org", data({ timeline: [member("leave")] }));
        let next = await reopen(cache);
        await expect(next.load()).resolves.toBeNull();

        next.observeRoomData(roomId, data({ required_state: [member("join") as never], timeline: [message("$a")] }));
        next = await reopen(next);
        const snapshot = (await next.load())!;
        expect(Object.keys(snapshot.rooms)).toEqual([roomId]);
        await next.dispose();
    });

    it("keeps account data and only the user's own receipts", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        cache.observeAccountData(
            new MatrixEvent({ type: EventType.Direct, content: { "@bob:example.org": [roomId] } }),
        );
        cache.observeRoomAccountData(
            roomId,
            new MatrixEvent({ type: EventType.FullyRead, content: { event_id: "$a" }, room_id: roomId }),
        );
        cache.observeReceipt(
            roomId,
            new MatrixEvent({
                type: EventType.Receipt,
                content: {
                    $a: {
                        "m.read": { [userId]: { ts: 5 }, "@bob:example.org": { ts: 6 } },
                    },
                },
            }),
        );
        // An older receipt does not replace a newer one.
        cache.observeReceipt(
            roomId,
            new MatrixEvent({ type: EventType.Receipt, content: { $older: { "m.read": { [userId]: { ts: 1 } } } } }),
        );

        const snapshot = (await (await reopen(cache)).load())!;
        expect(snapshot.accountData).toEqual([{ type: EventType.Direct, content: { "@bob:example.org": [roomId] } }]);
        expect(snapshot.roomAccountData?.[roomId]).toEqual([
            { type: EventType.FullyRead, content: { event_id: "$a" } },
        ]);
        expect(snapshot.receipts?.[roomId]).toEqual({
            type: EventType.Receipt,
            content: { $a: { "m.read": { [userId]: { ts: 5 } } } },
        });
    });

    it("keeps only the latest event of quiet rooms on big accounts", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        for (let i = 0; i < 302; i++) {
            cache.observeRoomData(
                `!r${i}:example.org`,
                data({
                    bump_stamp: i,
                    limited: true,
                    prev_batch: `t${i}`,
                    timeline: [message(`$${i}a`), message(`$${i}b`)],
                }),
            );
        }
        const snapshot = (await (await reopen(cache)).load())!;
        expect(snapshot.rooms["!r301:example.org"].timeline).toHaveLength(2);
        expect(snapshot.rooms["!r0:example.org"].timeline.map((event) => event.event_id)).toEqual(["$0b"]);
        expect(snapshot.rooms["!r0:example.org"].prev_batch).toBeUndefined();
    });

    it("saves each room's notification count ledger with it, and not the room while its counts are pending", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        const ledger: SavedLedger = {
            version: 1,
            segments: [[["$a", 8 | 16 | 64]]],
            receipts: { main: { public: { best: "$z" } } },
            receiptsComplete: true,
        };
        let saved: SavedLedger | "pending" = ledger;
        cache.setCountsSource((id) => (id === roomId ? saved : undefined));
        cache.observeRoomData(roomId, data({ initial: true, timeline: [message("$a")] }));
        cache.observeCounts(roomId);
        await cache.flush();

        // New events arrive while their counts are worked out: the room's record stays as it was.
        saved = "pending";
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        await cache.flush();
        let next = await reopen(cache);
        let snapshot = (await next.load())!;
        expect(snapshot.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$a"]);
        expect(next.restoredCounts).toEqual(new Map([[roomId, ledger]]));

        // Once they are worked out, both are written.
        const later: SavedLedger = {
            ...ledger,
            segments: [
                [
                    ["$a", 8],
                    ["$b", 8 | 16 | 64],
                ],
            ],
        };
        saved = later;
        next.setCountsSource(() => later);
        next.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        next = await reopen(next);
        snapshot = (await next.load())!;
        expect(snapshot.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$a", "$b"]);
        expect(next.restoredCounts).toEqual(new Map([[roomId, later]]));
        // A room the cache does not keep has no ledger saved either.
        next.observeCounts("!unknown:example.org");
        await next.dispose();
    });

    it("keeps a room's last record when its counts will never be finished, without trying again", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        let saved: SavedLedger | "unfinished" | undefined = undefined;
        const source = vi.fn((): SavedLedger | "unfinished" | undefined => saved);
        cache.setCountsSource(source);
        cache.observeRoomData(roomId, data({ initial: true, timeline: [message("$a")] }));
        await cache.flush();

        // Sync stopped half way through a response that changed the room.
        saved = "unfinished";
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        await cache.flush();
        const asked = source.mock.calls.length;
        await cache.flush();
        expect(source.mock.calls.length).toBe(asked);

        const next = await reopen(cache);
        expect((await next.load())!.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$a"]);
        await next.dispose();
    });

    it("writes a room a sync response changed only once the whole response is applied", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ initial: true, timeline: [message("$a")] }));
        await cache.flush();

        cache.beginResponse();
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        // Not even when the page closes half way: the room keeps its last whole record.
        cache.flushNow();
        await cache.flush();
        const reader = new SlidingSyncCache(userId, deviceId);
        expect((await reader.load())!.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$a"]);
        await reader.dispose();

        cache.endResponse();
        const next = await reopen(cache);
        expect((await next.load())!.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$a", "$b"]);
        await next.dispose();
    });

    it("keeps only the newest events of a quiet room's notification count ledger", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        const events = Array.from({ length: 50 }, (_, i): SavedEvent => [`$e${i}`, 0]);
        cache.setCountsSource(() => ({ version: 1, segments: [events], receipts: {}, receiptsComplete: true }));
        for (let i = 0; i < 302; i++) {
            const id = `!r${i}:example.org`;
            cache.observeRoomData(id, data({ bump_stamp: i, timeline: [message(`$${i}a`)] }));
            cache.observeCounts(id);
        }
        const next = await reopen(cache);
        await next.load();

        expect(next.restoredCounts.get("!r301:example.org")?.segments[0]).toHaveLength(50);
        expect(next.restoredCounts.get("!r0:example.org")?.segments[0].map(([id]) => id)).toEqual(
            events.slice(-30).map(([id]) => id),
        );
        await next.dispose();
    });

    it("forgets rooms on request, and keeps sessions apart", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        cache.observeRoomData("!other:example.org", data({ timeline: [message("$b")] }));
        cache.forgetRooms([roomId]);
        const snapshot = (await (await reopen(cache)).load())!;
        expect(Object.keys(snapshot.rooms)).toEqual(["!other:example.org"]);

        const otherSession = new SlidingSyncCache(userId, "OTHER");
        await expect(otherSession.load()).resolves.toBeNull();
        await otherSession.dispose();
    });

    it("drops a forgotten room from the snapshot it handed out, so a room restored later is not shown", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        cache.observeRoomData("!other:example.org", data({ timeline: [message("$b")] }));
        const reopened = await reopen(cache);
        const snapshot = (await reopened.load())!;
        reopened.forgetRooms([roomId]);
        expect(Object.keys(snapshot.rooms)).toEqual(["!other:example.org"]);
        await reopened.dispose();
    });

    it("starts writing in the calling task when the page closes, so the write is not lost", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        // The database is open once anything has been read or written.
        await cache.load();
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
        cache.flushNow();
        // Created before any other task or microtask could run.
        expect(transaction).toHaveBeenCalledWith(["rooms", "meta"], "readwrite");
        transaction.mockRestore();
        const snapshot = (await (await reopen(cache)).load())!;
        expect(snapshot.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$a"]);
    });

    it("still writes when the page closes before the database has opened", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        cache.flushNow();
        const snapshot = (await (await reopen(cache)).load())!;
        expect(Object.keys(snapshot.rooms)).toEqual([roomId]);
    });

    it("keeps the newest data when a closing write follows one already under way", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        await cache.load();
        cache.observeRoomData(roomId, data({ name: "First", timeline: [message("$a")] }));
        const earlier = cache.flush();
        cache.observeRoomData(roomId, data({ name: "Second", timeline: [message("$b")] }));
        cache.flushNow();
        await earlier;
        const snapshot = (await (await reopen(cache)).load())!;
        expect(snapshot.rooms[roomId].name).toBe("Second");
        expect(snapshot.rooms[roomId].timeline.map((event) => event.event_id)).toEqual(["$a", "$b"]);
    });

    it("writes nothing more once its saved data has been deleted, such as at logout", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        await cache.load();
        cache.observeRoomData(roomId, data({ timeline: [message("$private")] }));
        await SlidingSyncCache.deleteAll();
        // Pending writes, later changes and page-hide flushes must not recreate the data.
        cache.observeRoomData(roomId, data({ timeline: [message("$later")] }));
        await cache.flush();
        await new Promise((resolve) => setTimeout(resolve, 1600));
        const next = new SlidingSyncCache(userId, deviceId);
        await expect(next.load()).resolves.toBeNull();
        await next.dispose();
    });

    it("stops writing when another window deletes the saved data", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        await cache.flush();
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        // Another window deletes the database directly, without this window's cache knowing.
        await new Promise<void>((resolve, reject) => {
            const request = indexedDB.deleteDatabase(SlidingSyncCache.databaseName(userId, deviceId));
            request.onsuccess = (): void => resolve();
            request.onerror = (): void => reject(request.error);
        });
        await cache.flush();
        const next = new SlidingSyncCache(userId, deviceId);
        await expect(next.load()).resolves.toBeNull();
        await next.dispose();
    });

    it("shows nothing a deletion under way removes to a cache opened meanwhile, which then keeps working", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        await cache.flush();
        // A write is under way when the deletion starts, and the next session's cache reads during it.
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        const writing = cache.flush();
        const deletion = SlidingSyncCache.deleteAll();
        const next = new SlidingSyncCache(userId, deviceId);
        const loaded = next.load();
        await Promise.all([writing, deletion]);
        await expect(loaded).resolves.toBeNull();
        expect(next.isClosed).toBe(false);
        next.observeRoomData("!next:example.org", data({ timeline: [message("$c")] }));
        await next.flush();
        await next.dispose();
        const after = new SlidingSyncCache(userId, deviceId);
        expect(Object.keys((await after.load())?.rooms ?? {})).toEqual(["!next:example.org"]);
        await after.dispose();
    });

    it("finishes deletions that overlap, while a cache waits for them to open", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        await cache.flush();
        const first = SlidingSyncCache.deleteAll();
        const waiting = new SlidingSyncCache(userId, deviceId);
        const loaded = waiting.load();
        // The second deletion stops the waiting cache, which must not wait for the deletion in turn.
        const second = SlidingSyncCache.deleteAll();
        await Promise.all([first, second]);
        await expect(loaded).resolves.toBeNull();
        expect(waiting.isClosed).toBe(true);
    });

    it("deletes every session's saved data", async () => {
        const cache = new SlidingSyncCache(userId, deviceId);
        cache.observeRoomData(roomId, data({ timeline: [message("$a")] }));
        await cache.dispose();
        await SlidingSyncCache.deleteAll();
        const next = new SlidingSyncCache(userId, deviceId);
        await expect(next.load()).resolves.toBeNull();
        await next.dispose();
    });
});

describe("checkpointed sliding sync", () => {
    const context = {
        baseUrl: "https://example.org",
        sessionNonce: "session",
        deviceKeyFingerprint: "key",
        shape: "retention-off",
        conn_id: "aether-resume-v1",
    };
    const lists = Object.fromEntries(
        ["recent", "spaces", "invites", "favourites", "dms", "untagged"].map((name) => [
            name,
            { ranges: [[0, name === "recent" ? 19 : 399]], count: name === "untagged" ? 301 : 0 },
        ]),
    );
    const response = (pos: string) => ({ pos, lists, reconciled: true });
    const create = () => new SlidingSyncCache(userId, deviceId, context);
    const other = "!other:example.org";
    const peer = "@bob:example.org";
    const receipt = (id: string, ts: number) =>
        new MatrixEvent({
            type: EventType.Receipt,
            content: {
                [id]: {
                    "m.read": { [peer]: { ts, thread_id: "main" } },
                    "m.read.private": { [userId]: { ts, thread_id: "$thread" } },
                },
            },
        });
    const account = (value: string) => new MatrixEvent({ type: "org.example.setting", content: { value } });

    afterEach(async () => {
        vi.restoreAllMocks();
        await SlidingSyncCache.deleteAll();
    });

    async function seed() {
        const cache = create();
        const seq = cache.beginResponse();
        cache.observeRoomData(roomId, data({ initial: true, timeline: [message("$a")], prev_batch: "history" }));
        cache.observeRoomData(other, data({ initial: true }));
        cache.observeAccountData(account("old"));
        await cache.commitResponse(seq, { ...response("one"), profiles: new Map([[peer, { name: "Bob" }]]) });
        return cache;
    }

    async function read() {
        const cache = create();
        const snapshot = await cache.load();
        return { cache, snapshot };
    }

    it("waits for all counts and never publishes a slice, a removal or account data early", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        cache.forgetRooms([other]);
        cache.observeAccountData(account("new"));
        cache.flushNow();
        await cache.flush();
        const before = await read();
        expect(before.cache.checkpoint?.pos).toBe("one");
        expect(before.snapshot?.rooms[other]).toBeDefined();
        expect(before.snapshot?.accountData?.[0].content.value).toBe("old");

        const drain = Promise.withResolvers<void>();
        const started = Promise.withResolvers<void>();
        const ledger: SavedLedger = { version: 1, segments: [[["$b", 8]]], receipts: {}, receiptsComplete: true };
        let pending = true;
        cache.setCountsSource(
            () => (pending ? "pending" : ledger),
            async () => {
                started.resolve();
                await drain.promise;
                pending = false;
                cache.observeCounts(roomId);
            },
        );
        const committing = cache.commitResponse(seq, response("two"));
        await started.promise;
        expect(() => cache.beginResponse()).toThrow();
        cache.flushNow();
        const during = await read();
        expect(during.cache.checkpoint?.pos).toBe("one");
        expect(during.snapshot?.rooms[roomId].timeline).toHaveLength(1);
        expect(during.cache.restoredCounts.size).toBe(0);
        drain.resolve();
        await committing;
        const after = await read();
        expect(after.cache.checkpoint).toMatchObject({
            ...context,
            pos: "two",
            lists,
            roomIds: [roomId],
            userId,
            deviceId,
        });
        expect(after.cache.checkpoint).not.toHaveProperty("since");
        expect(after.cache.restoredProfiles.get(peer)).toEqual({ name: "Bob" });
        expect(after.cache.restoredCounts.get(roomId)).toEqual(ledger);
        expect(after.snapshot?.accountData?.[0].content.value).toBe("new");
        expect(after.snapshot?.rooms[other]).toBeUndefined();
        expect(after.snapshot?.rooms[roomId].timeline).toHaveLength(2);
        expect(after.snapshot?.rooms[roomId].prev_batch).toBe("history");
        await expect(cache.commitResponse(seq, response("stale"))).rejects.toThrow();
    });

    it("commits promotion, demotion, history boundaries and complete unread evidence together", async () => {
        const cache = create();
        const first = cache.beginResponse();
        const id = (i: number) => `!r${i}:example.org`;
        const events = Array.from({ length: 50 }, (_, i): SavedEvent => [`$e${i}`, 0]);
        cache.setCountsSource(() => ({ version: 1, segments: [events], receipts: {}, receiptsComplete: true }));
        for (let i = 0; i < 301; i++) {
            cache.observeRoomData(
                id(i),
                data({
                    initial: true,
                    bump_stamp: i,
                    prev_batch: "history",
                    timeline: Array.from({ length: i === 300 ? 31 : 2 }, (_, j) => message(`$${i}-${j}`)),
                }),
            );
        }
        await cache.commitResponse(first, response("one"));
        const before = await read();
        expect(before.cache.historyAnchor(id(0))).toBe("$0-1");
        expect(before.cache.historyAnchor(id(300))).toBe("$300-1");
        expect(before.snapshot?.rooms[id(300)].timeline).toHaveLength(30);
        expect(before.snapshot?.rooms[id(1)].prev_batch).toBe("history");
        expect(before.cache.restoredCounts.get(id(0))?.segments[0]).toHaveLength(50);
        const next = cache.beginResponse();
        cache.observeRoomData(id(0), data({ bump_stamp: 501, timeline: [message("$new")] }));
        await cache.commitResponse(next, response("two"));
        const after = await read();
        expect(after.cache.checkpoint?.pos).toBe("two");
        expect(after.snapshot?.rooms[id(0)].timeline).toHaveLength(2);
        expect(after.cache.historyAnchor(id(0))).toBe("$0-1");
        expect(after.snapshot?.rooms[id(1)].timeline).toHaveLength(1);
        expect(after.snapshot?.rooms[id(1)].prev_batch).toBeUndefined();
        expect(after.cache.historyAnchor(id(1))).toBe("$1-1");
    });

    /** The content of the room's saved receipt event, which this cache writes as one event. */
    const receiptContent = (snapshot: SlidingSyncSnapshot | null | undefined): unknown => {
        const receipts = snapshot?.receipts?.[roomId];
        return Array.isArray(receipts) ? undefined : receipts?.content;
    };

    it("commits receipt-only deltas, evicts markers outside the timeline and keeps own receipts", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        cache.observeReceipt(roomId, receipt("$a", 3));
        await cache.commitResponse(seq, response("two"));
        const after = await read();
        expect(after.cache.checkpoint?.pos).toBe("two");
        expect(receiptContent(after.snapshot)).toEqual(receipt("$a", 3).getContent());
        const next = cache.beginResponse();
        cache.observeRoomData(roomId, data({ limited: true, timeline: [message("$b")] }));
        await cache.commitResponse(next, response("three"));
        expect(receiptContent((await read()).snapshot)).toEqual({
            $a: { "m.read.private": { [userId]: { ts: 3, thread_id: "$thread" } } },
        });
        const last = cache.beginResponse();
        cache.observeReceipt(roomId, receipt("$b", 5));
        cache.observeReceipt(roomId, receipt("$outside", 6));
        await cache.commitResponse(last, response("four"));
        expect(receiptContent((await read()).snapshot)).toEqual({
            $outside: { "m.read.private": { [userId]: { ts: 6, thread_id: "$thread" } } },
        });
    });

    it("keeps receipts of one reader on one event in different threads apart", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        // The unthreaded and the main timeline receipts of one reader, on the same event.
        cache.observeReceipt(
            roomId,
            new MatrixEvent({
                type: EventType.Receipt,
                content: { $a: { "m.read": { [peer]: { ts: 3 } } } },
            }),
        );
        cache.observeReceipt(
            roomId,
            new MatrixEvent({
                type: EventType.Receipt,
                content: { $a: { "m.read": { [peer]: { ts: 4, thread_id: "main" } } } },
            }),
        );
        await cache.commitResponse(seq, response("two"));
        const saved = (await read()).snapshot?.receipts?.[roomId];
        const events = Array.isArray(saved) ? saved : [saved];
        const scopes = events.map((event) => event?.content.$a?.["m.read"]?.[peer]);
        expect(scopes).toEqual(expect.arrayContaining([{ ts: 3 }, { ts: 4, thread_id: "main" }]));
    });

    it.each([
        ["the position", "QuotaExceededError"],
        ["a room", "DataCloneError"],
    ])("aborts all puts when writing %s fails with %s, then clears the previous position", async (what, name) => {
        const cache = await seed();
        const seq = cache.beginResponse();
        // The removal comes first, so a failing room write has an earlier change to undo.
        cache.forgetRooms([other]);
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        cache.observeAccountData(account("new"));
        const put = IDBObjectStore.prototype.put;
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
            const failing = what === "a room" ? this.name === "rooms" : key === "resume";
            if (failing) throw new DOMException("cannot write", name);
            return put.call(this, value, key);
        });
        await expect(cache.commitResponse(seq, response("two"))).rejects.toMatchObject({ name });
        expect(cache.checkpoint).toBeUndefined();
        const after = await read();
        expect(after.cache.checkpoint).toBeUndefined();
        expect(after.snapshot?.rooms[roomId].timeline).toHaveLength(1);
        expect(after.snapshot?.rooms[other]).toBeDefined();
        expect(after.snapshot?.accountData?.[0].content.value).toBe("old");
    });

    it("rolls back the whole transaction even after the position put succeeds", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        cache.observeRoomData(roomId, data({ timeline: [message("$uncommitted")] }));
        cache.forgetRooms([other]);
        const put = IDBObjectStore.prototype.put;
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
            const request = put.call(this, value, key);
            if (key === "resume") request.onsuccess = () => this.transaction.abort();
            return request;
        });
        await expect(cache.commitResponse(seq, response("two"))).rejects.toMatchObject({ name: "AbortError" });
        const after = await read();
        expect(after.cache.checkpoint).toBeUndefined();
        expect(after.snapshot?.rooms[roomId].timeline).toHaveLength(1);
        expect(after.snapshot?.rooms[other]).toBeDefined();
    });

    it("never reinstalls a position cleared during commit", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        const put = IDBObjectStore.prototype.put;
        let clearing: Promise<void> | undefined;
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
            const request = put.call(this, value, key);
            if (key === "resume")
                request.onsuccess = () => {
                    clearing = cache.clearResume();
                };
            return request;
        });
        await expect(cache.commitResponse(seq, response("two"))).rejects.toThrow("cancelled");
        await clearing;
        expect(cache.checkpoint).toBeUndefined();
        expect((await read()).cache.checkpoint).toBeUndefined();
    });

    it("keeps a count revision that arrives during a position-only transaction", async () => {
        const cache = await seed();
        const ledger: SavedLedger = { version: 1, segments: [[["$a", 8]]], receipts: {}, receiptsComplete: true };
        cache.setCountsSource(() => ledger);
        const put = IDBObjectStore.prototype.put;
        vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
            const request = put.call(this, value, key);
            if (key === "resume") request.onsuccess = () => cache.observeCounts(roomId);
            return request;
        });
        await cache.commitResponse(cache.beginResponse(), response("two"));
        await cache.flush();
        const after = await read();
        expect(after.cache.checkpoint?.pos).toBe("two");
        expect(after.cache.restoredCounts.get(roomId)).toEqual(ledger);
    });

    it("waits out timeline sticky events and never restores a new lifetime", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        const now = vi.spyOn(Date, "now").mockReturnValue(100);
        const sticky = {
            ...message("$sticky"),
            msc4354_sticky: { duration_ms: 300 },
            unsigned: { msc4354_sticky_duration_ttl_ms: 20 },
        };
        cache.observeRoomData(roomId, data({ timeline: [sticky] }));
        await cache.commitResponse(seq, response("two"));
        expect((await read()).cache.checkpoint).toBeUndefined();
        now.mockReturnValue(121);
        await cache.commitResponse(cache.beginResponse(), response("three"));
        const after = await read();
        expect(after.cache.checkpoint?.pos).toBe("three");
        expect(after.snapshot?.rooms[roomId].timeline.at(-1)).not.toHaveProperty("msc4354_sticky");
        expect(sticky.msc4354_sticky.duration_ms).toBe(300);
    });

    it("fences an unfinished ledger and leaves the last complete room on disk", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        cache.setCountsSource(() => "unfinished");
        cache.observeRoomData(roomId, data({ timeline: [message("$b")] }));
        await expect(cache.commitResponse(seq, response("two"))).rejects.toThrow("Unfinished");
        const after = await read();
        expect(after.cache.checkpoint).toBeUndefined();
        expect(after.snapshot?.rooms[roomId].timeline).toHaveLength(1);
    });

    it.each(["baseUrl", "shape", "sessionNonce", "deviceKeyFingerprint", "conn_id"])(
        "rejects a changed %s",
        async (key) => {
            await (await seed()).dispose();
            const otherSession = new SlidingSyncCache(userId, deviceId, { ...context, [key]: "different" });
            expect(await otherSession.load()).toBeNull();
            expect((await read()).cache.checkpoint).toBeUndefined();
        },
    );

    it("rejects a checkpoint whose room manifest is incomplete", async () => {
        await (await seed()).dispose();
        await new Promise<void>((resolve, reject) => {
            const request = indexedDB.open(SlidingSyncCache.databaseName(userId, deviceId));
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                const transaction = db.transaction("rooms", "readwrite");
                transaction.objectStore("rooms").delete(other);
                transaction.oncomplete = () => {
                    db.close();
                    resolve();
                };
            };
        });
        expect((await read()).cache.checkpoint).toBeUndefined();
        expect((await read()).snapshot).toBeNull();
    });

    it("saves the answered ranges when a resumed list outgrows its window", async () => {
        await (await seed()).dispose();
        const { cache } = await read();
        const grown = { ...lists, dms: { count: 401, ranges: [[0, 399]] } };
        await cache.commitResponse(cache.beginResponse(), { ...response("two"), lists: grown });
        expect((await read()).cache.checkpoint).toMatchObject({ pos: "two", lists: grown });
    });

    it("clears immediately on fallback and on logout", async () => {
        const cache = await seed();
        const clearing = cache.clearResume();
        expect(cache.checkpoint).toBeUndefined();
        await clearing;
        expect((await read()).cache.checkpoint).toBeUndefined();
        const second = await seed();
        await SlidingSyncCache.deleteAll();
        expect(second.checkpoint).toBeUndefined();
        expect((await read()).snapshot).toBeNull();
    });

    it("declines an incomplete base and never certifies old presentation rows", async () => {
        const old = new SlidingSyncCache(userId, deviceId);
        old.observeRoomData(roomId, data({ required_state: [roomName("Stale") as never] }));
        await old.dispose();
        const cache = create();
        await cache.load();
        await cache.commitResponse(cache.beginResponse(), response("one"));
        expect(cache.checkpoint).toBeUndefined();
        const seq = cache.beginResponse();
        cache.observeRoomData(roomId, data({ initial: true }));
        await cache.commitResponse(seq, {
            ...response("two"),
            lists: { ...lists, dms: { count: 40, ranges: [[0, 1]] } },
        });
        expect(cache.checkpoint).toBeUndefined();
        await cache.commitResponse(cache.beginResponse(), response("three"));
        const after = await read();
        expect(after.cache.checkpoint?.pos).toBe("three");
        expect(after.snapshot?.rooms[roomId].required_state).toEqual([]);
    });

    it("fences invites and active or unknown sticky lifetimes", async () => {
        const cache = await seed();
        const seq = cache.beginResponse();
        cache.observeRoomData(other, data({ invite_state: [member("invite") as never] }));
        await cache.commitResponse(seq, response("two"));
        expect((await read()).cache.checkpoint).toBeUndefined();
        const next = cache.beginResponse();
        cache.forgetRooms([other]);
        await cache.commitResponse(next, response("three"));
        expect(cache.checkpoint?.pos).toBe("three");
        await cache.commitResponse(cache.beginResponse(), { ...response("four"), stickyEvents: [{}] });
        await cache.commitResponse(cache.beginResponse(), response("five"));
        expect((await read()).cache.checkpoint).toBeUndefined();
    });

    it("retains authoritative state and redacts targets without modifying the wire response", async () => {
        const cache = create();
        const seq = cache.beginResponse();
        const event = message("$a");
        cache.observeRoomData(
            roomId,
            data({
                initial: true,
                required_state: [roomName("New") as never],
                timeline: [roomName("Old"), event, event],
            }),
        );
        await cache.commitResponse(seq, response("one"));
        const next = cache.beginResponse();
        cache.observeRoomData(
            roomId,
            data({
                timeline: [
                    roomName("Old"),
                    { ...message("$redaction"), type: EventType.RoomRedaction, content: { redacts: "$a" } },
                ],
            }),
        );
        await cache.commitResponse(next, response("two"));
        const room = (await read()).snapshot!.rooms[roomId];
        expect(room.required_state).toEqual([roomName("New")]);
        expect(room.timeline).toHaveLength(3);
        expect(room.timeline[1].content).toEqual({});
        expect(event.content.body).toBe("$a");
    });

    it("keeps a redacted thread root's bundled thread summary", async () => {
        const cache = create();
        const seq = cache.beginResponse();
        const thread = { count: 2, current_user_participated: true, latest_event: message("$reply") };
        const root = { ...message("$root"), unsigned: { "m.relations": { "m.thread": thread } } };
        cache.observeRoomData(roomId, data({ initial: true, timeline: [root] }));
        await cache.commitResponse(seq, response("one"));
        const next = cache.beginResponse();
        cache.observeRoomData(
            roomId,
            data({
                timeline: [{ ...message("$redaction"), type: EventType.RoomRedaction, content: { redacts: "$root" } }],
            }),
        );
        await cache.commitResponse(next, response("two"));
        const saved = (await read()).snapshot!.rooms[roomId].timeline.find((e) => e.event_id === "$root")!;
        expect(saved.content).toEqual({});
        expect(saved.unsigned?.["m.relations"]).toEqual({ "m.thread": thread });
        expect(saved.unsigned?.redacted_because?.event_id).toBe("$redaction");
    });

    describe("reading early, then adopting once the session is known", () => {
        it("reads the rows once, and adopts them with the position and profiles for a resume", async () => {
            await (await seed()).dispose();
            const cache = new SlidingSyncCache(userId, deviceId);
            const reading = cache.read();
            expect(cache.read()).toBe(reading);
            await expect(cache.hasUsableRows()).resolves.toBe(true);
            const snapshot = await cache.adopt(context);
            expect(Object.keys(snapshot?.rooms ?? {}).sort()).toEqual([other, roomId].sort());
            expect(cache.checkpoint?.pos).toBe("one");
            expect(cache.restoredProfiles.get(peer)).toEqual({ name: "Bob" });
            await cache.dispose();
        });

        it("shows the rows without a context, but never resumes from them", async () => {
            await (await seed()).dispose();
            const cache = new SlidingSyncCache(userId, deviceId);
            await cache.read();
            const snapshot = await cache.adopt(undefined);
            expect(snapshot?.rooms[roomId]).toBeDefined();
            expect(cache.checkpoint).toBeUndefined();
            expect(cache.restoredProfiles.size).toBe(0);
            await cache.dispose();
        });

        it("deletes rows that do not match the resuming session, showing none of them", async () => {
            await (await seed()).dispose();
            const cache = new SlidingSyncCache(userId, deviceId);
            await expect(cache.hasUsableRows()).resolves.toBe(true);
            await expect(cache.adopt({ ...context, deviceKeyFingerprint: "new key" })).resolves.toBeNull();
            expect(cache.checkpoint).toBeUndefined();
            await cache.dispose();
            const next = new SlidingSyncCache(userId, deviceId);
            await expect(next.hasUsableRows()).resolves.toBe(false);
            await next.dispose();
        });

        it("is adopted once", async () => {
            const cache = new SlidingSyncCache(userId, deviceId);
            await cache.adopt(undefined);
            await expect(cache.adopt(context)).rejects.toThrow("already adopted");
            await cache.dispose();
        });

        it("adopts nothing once its position was fenced during the read", async () => {
            await (await seed()).dispose();
            const cache = new SlidingSyncCache(userId, deviceId);
            const adopting = cache.adopt(context);
            void cache.clearResume();
            await expect(adopting).resolves.toBeNull();
            expect(cache.checkpoint).toBeUndefined();
            await cache.dispose();
        });

        it("counts rooms an ordinary session saved, even without a history token, as rows to show", async () => {
            const ordinary = new SlidingSyncCache(userId, deviceId);
            ordinary.observeRoomData(roomId, data({ timeline: [message("$a")] }));
            await ordinary.dispose();
            const cache = new SlidingSyncCache(userId, deviceId);
            await expect(cache.hasUsableRows()).resolves.toBe(true);
            await cache.dispose();
        });

        it("has no usable rows when nothing is saved", async () => {
            const cache = new SlidingSyncCache(userId, deviceId);
            await expect(cache.hasUsableRows()).resolves.toBe(false);
            await cache.dispose();
        });
    });

    describe("deleting one session's saved data", () => {
        it("deletes that session's database only, stopping its caches open in this window", async () => {
            const live = await seed();
            const bob = new SlidingSyncCache("@bob:example.org", deviceId);
            bob.observeRoomData(roomId, data({ initial: true, timeline: [message("$a")] }));
            await bob.flush();
            await SlidingSyncCache.deleteSession(userId, deviceId);
            expect(live.isClosed).toBe(true);
            expect(live.checkpoint).toBeUndefined();
            expect(bob.isClosed).toBe(false);
            expect(live.belongsTo(userId, deviceId)).toBe(true);
            expect(bob.belongsTo(userId, deviceId)).toBe(false);
            await bob.dispose();
            expect((await read()).snapshot).toBeNull();
            const bobAgain = new SlidingSyncCache("@bob:example.org", deviceId);
            await expect(bobAgain.hasUsableRows()).resolves.toBe(true);
            await bobAgain.dispose();
        });

        it("fails when another window keeps the database open", async () => {
            await (await seed()).dispose();
            // Another window's connection, which does not close when asked to.
            const held = await new Promise<IDBDatabase>((resolve, reject) => {
                const request = indexedDB.open(SlidingSyncCache.databaseName(userId, deviceId));
                request.onerror = () => reject(request.error);
                request.onsuccess = () => resolve(request.result);
            });
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            try {
                const deleting = SlidingSyncCache.deleteSession(userId, deviceId).then(
                    () => undefined,
                    (error: Error) => error,
                );
                await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
                await vi.advanceTimersByTimeAsync(5000);
                expect((await deleting)?.message).toMatch("is blocked");
            } finally {
                vi.useRealTimers();
                held.close();
            }
        });
    });
});
