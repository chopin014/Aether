import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PENDING_SERVER_EXPIRY_MS, PendingServersStore, PendingServersStoreEvent } from "./PendingServersStore";

describe("PendingServersStore", () => {
    let store: PendingServersStore;
    let changes: number;

    beforeEach(() => {
        vi.useFakeTimers();
        store = new PendingServersStore();
        changes = 0;
        store.on(PendingServersStoreEvent.Changed, () => changes++);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("lists servers being joined in the order the joins started", () => {
        store.add({ roomId: "!a:x", name: "A" });
        store.add({ roomId: "!b:x", name: "B" });
        expect(store.servers.map((s) => s.roomId)).toEqual(["!a:x", "!b:x"]);
        expect(store.has("!a:x")).toBe(true);
        expect(changes).toBe(2);
    });

    it("updates a server added again in its place", () => {
        store.add({ roomId: "!a:x", name: "!a:x" });
        store.add({ roomId: "!b:x", name: "B" });
        const before = store.servers;
        store.add({ roomId: "!a:x", name: "A", avatarUrl: "mxc://x/a" });
        expect(store.servers).toEqual([
            { roomId: "!a:x", name: "A", avatarUrl: "mxc://x/a" },
            { roomId: "!b:x", name: "B" },
        ]);
        expect(store.servers).not.toBe(before);
    });

    it("removes a server, once", () => {
        store.add({ roomId: "!a:x", name: "A" });
        store.remove("!a:x");
        store.remove("!a:x");
        expect(store.servers).toEqual([]);
        expect(store.has("!a:x")).toBe(false);
        expect(changes).toBe(2);
    });

    it("lets go of a server that neither arrives nor fails", () => {
        store.add({ roomId: "!a:x", name: "A" });
        vi.advanceTimersByTime(PENDING_SERVER_EXPIRY_MS - 1);
        store.add({ roomId: "!a:x", name: "A" });
        vi.advanceTimersByTime(PENDING_SERVER_EXPIRY_MS - 1);
        expect(store.has("!a:x")).toBe(true);
        vi.advanceTimersByTime(1);
        expect(store.servers).toEqual([]);
    });
});
