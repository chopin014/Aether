import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";

import { ConsoleLogger, getLogsForReport, IndexedDBLogStore } from "./rageshake";

describe("ConsoleLogger", () => {
    it("bounds memory without disk flushes while retaining recent diagnostics", () => {
        const logger = new ConsoleLogger();
        logger.log("I", "oldest message");
        const chunk = "x".repeat(64 * 1024);
        for (let i = 0; i < 40; i++) logger.log("I", chunk);
        logger.log("E", "latest message");

        const logs = logger.flush(true);
        expect(logs.length).toBeLessThanOrEqual(1024 * 1024);
        expect(logs).not.toContain("oldest message");
        expect(logs).toContain("latest message");
        expect(logger.flush(true)).toBe(logs);
        expect(logger.flush()).toBe(logs);
        expect(logger.flush()).toBe("");
    });

    it("bounds a single oversized message and continues recording afterwards", () => {
        const logger = new ConsoleLogger();
        logger.log("I", "x".repeat(2 * 1024 * 1024) + "message tail");
        logger.log("W", "next message");

        const logs = logger.flush();
        expect(logs.length).toBeLessThanOrEqual(1024 * 1024);
        expect(logs).toContain("message tail");
        expect(logs).toContain("next message");
    });

    it("preserves normal messages and redacts tokens before buffering", () => {
        const logger = new ConsoleLogger();
        logger.log("I", "joined call");
        logger.log("E", "request failed?token=secret-token");

        const logs = logger.flush();
        expect(logs).toContain("I joined call\n");
        expect(logs).toContain("E request failed?token=xxxxx\n");
        expect(logs).not.toContain("secret-token");
    });
});

const originalSetInterval = window.setInterval;
const originalKeyRange = globalThis.IDBKeyRange;

/** Lets the store run on a fake IndexedDB. connect() starts flushing every 30 seconds; these tests flush by hand. */
function useFakeIndexedDB(): void {
    globalThis.IDBKeyRange = IDBKeyRange;
    window.setInterval = vi.fn() as unknown as typeof window.setInterval;
}

function restoreIndexedDB(): void {
    globalThis.IDBKeyRange = originalKeyRange;
    window.setInterval = originalSetInterval;
}

describe("IndexedDBLogStore", () => {
    beforeEach(() => {
        useFakeIndexedDB();
    });

    afterEach(() => {
        restoreIndexedDB();
    });

    it("flushes once connected after a flush that came too early", async () => {
        const logger = new ConsoleLogger();
        const store = new IndexedDBLogStore(new IDBFactory(), logger);
        logger.log("I", "before the database opened");
        await expect(store.flush()).rejects.toThrow("No connected database");

        await store.connect();
        await expect(store.flush()).resolves.toBeUndefined();
        const logs = await store.consume();
        expect(logs.map((log) => log.lines).join("")).toContain("before the database opened");
    });

    it("runs a flush queued behind a failed one", async () => {
        const store = new IndexedDBLogStore(new IDBFactory(), new ConsoleLogger());
        const early = store.flush();
        const queued = store.flush();
        await expect(early).rejects.toThrow("No connected database");
        await expect(queued).rejects.toThrow("No connected database");

        await store.connect();
        await expect(store.flush()).resolves.toBeUndefined();
    });

    it("finishes a queued flush when another flush starts just before it runs", async () => {
        const logger = new ConsoleLogger();
        const store = new IndexedDBLogStore(new IDBFactory(), logger);
        await store.connect();
        logger.log("I", "first");
        const first = store.flush();
        const queued = store.flush();
        await first;
        // This flush starts before the queued one gets to run.
        logger.log("I", "third");
        await store.flush();
        const outcome = await Promise.race([
            queued.then(() => "finished"),
            new Promise((resolve) => setTimeout(() => resolve("stuck"), 100)),
        ]);
        expect(outcome).toBe("finished");
    });
});

describe("getLogsForReport", () => {
    const saved = {
        logger: global.mx_rage_logger,
        store: global.mx_rage_store,
        initStoragePromise: global.mx_rage_initStoragePromise,
    };

    beforeEach(() => {
        useFakeIndexedDB();
    });

    afterEach(() => {
        global.mx_rage_logger = saved.logger;
        global.mx_rage_store = saved.store;
        global.mx_rage_initStoragePromise = saved.initStoragePromise;
        restoreIndexedDB();
    });

    it("waits for the log store to connect", async () => {
        global.mx_rage_logger = new ConsoleLogger();
        global.mx_rage_store = new IndexedDBLogStore(new IDBFactory(), global.mx_rage_logger);
        const connecting = Promise.withResolvers<void>();
        global.mx_rage_initStoragePromise = connecting.promise;
        global.mx_rage_logger.log("I", "sent before the store connected");

        const report = getLogsForReport();
        await global.mx_rage_store.connect();
        connecting.resolve();

        const logs = await report;
        expect(logs.map((log) => log.lines).join("")).toContain("sent before the store connected");
        // And later reports keep working.
        await expect(getLogsForReport()).resolves.toBeDefined();
    });

    it("sends the logs kept in memory when the store could not connect", async () => {
        global.mx_rage_logger = new ConsoleLogger();
        global.mx_rage_store = new IndexedDBLogStore(new IDBFactory(), global.mx_rage_logger);
        global.mx_rage_initStoragePromise = Promise.reject(new Error("Failed to open log database"));
        global.mx_rage_logger.log("I", "kept in memory");

        const logs = await getLogsForReport();
        expect(logs).toEqual([{ id: "-", lines: expect.stringContaining("kept in memory") }]);
    });
});
