/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

import type { SeshatRequest } from "./seshat-operations.js";

vi.mock("electron", () => ({
    app: { getPath: vi.fn(() => "/data") },
    ipcMain: { on: vi.fn() },
    utilityProcess: { fork: vi.fn() },
}));
vi.mock("./store.js", () => ({ default: { instance: undefined } }));

const { SeshatProcess, getOrCreatePassphrase } = await import("./seshat.js");

/** A search index process that answers each request with its name, unless told to stay silent. */
class FakeChild extends EventEmitter {
    public readonly received: SeshatRequest[] = [];
    public silent = false;
    public postMessage(message: SeshatRequest): void {
        this.received.push(message);
        if (!this.silent) queueMicrotask(() => this.emit("message", { id: message.id, reply: message.name }));
    }
}

describe("SeshatProcess", () => {
    const request = (name: string): Omit<SeshatRequest, "id"> => ({
        name,
        args: [],
        eventStorePath: "/data/EventStore",
    });

    it("starts the process on first use and sends requests once it has started", async () => {
        const child = new FakeChild();
        const fork = vi.fn(() => child);
        const seshat = new SeshatProcess(fork);
        expect(fork).not.toHaveBeenCalled();

        const answer = seshat.request(request("getStats"));
        expect(fork).toHaveBeenCalledOnce();
        await Promise.resolve();
        expect(child.received).toHaveLength(0);
        child.emit("spawn");

        await expect(answer).resolves.toEqual({ reply: "getStats" });
        await expect(seshat.request(request("commitLiveEvents"))).resolves.toEqual({ reply: "commitLiveEvents" });
        expect(fork).toHaveBeenCalledOnce();
    });

    it("answers outstanding requests with an error when the process stops, and starts a new one next time", async () => {
        const first = new FakeChild();
        first.silent = true;
        const second = new FakeChild();
        const fork = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
        const seshat = new SeshatProcess(fork);

        const answer = seshat.request(request("initEventIndex"));
        first.emit("spawn");
        await vi.waitFor(() => expect(first.received).toHaveLength(1));
        first.emit("exit", 9);
        await expect(answer).resolves.toEqual({ error: { message: "The search index process stopped (code 9)" } });

        const next = seshat.request(request("getStats"));
        second.emit("spawn");
        await expect(next).resolves.toEqual({ reply: "getStats" });
    });

    it("answers a request whose process could not start", async () => {
        const child = new FakeChild();
        const seshat = new SeshatProcess(() => child);
        const answer = seshat.request(request("getStats"));
        child.emit("exit", 1);
        await expect(answer).resolves.toMatchObject({ error: { message: expect.stringContaining("stopped") } });
        expect(child.received).toHaveLength(0);
    });
});

describe("event index passphrase", () => {
    it("preserves the existing index when the keychain cannot be read", async () => {
        const store = { getSecret: vi.fn().mockRejectedValue(new Error("keychain locked")), setSecret: vi.fn() };
        const removeOldIndex = vi.fn();
        await expect(getOrCreatePassphrase(store, "index-key", removeOldIndex)).rejects.toThrow("keychain locked");
        expect(store.setSecret).not.toHaveBeenCalled();
        expect(removeOldIndex).not.toHaveBeenCalled();
    });

    it("never returns a passphrase when the newly created key cannot be stored", async () => {
        const store = {
            getSecret: vi.fn().mockResolvedValue(undefined),
            setSecret: vi.fn().mockRejectedValue(new Error("locked")),
        };
        await expect(getOrCreatePassphrase(store, "index-key")).rejects.toThrow("locked");
    });

    it("uses the same stored key when initializations overlap", async () => {
        const store = { getSecret: vi.fn().mockResolvedValue(undefined), setSecret: vi.fn() };
        const removeOldIndex = vi.fn();
        const [first, second] = await Promise.all([
            getOrCreatePassphrase(store, "index-key", removeOldIndex),
            getOrCreatePassphrase(store, "index-key", removeOldIndex),
        ]);
        expect(removeOldIndex).toHaveBeenCalledOnce();
        expect(first).toBe(second);
        expect(store.setSecret).toHaveBeenCalledExactlyOnceWith("index-key", first);
    });
});
