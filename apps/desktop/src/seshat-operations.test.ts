/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type SeshatModule, SeshatOperations, type SeshatRequest } from "./seshat-operations.js";

class FakeReindexError extends Error {}

function fakeModule(): { module: SeshatModule; index: Record<string, ReturnType<typeof vi.fn>>; opened: string[] } {
    const opened: string[] = [];
    const index = {
        addEvent: vi.fn(),
        commit: vi.fn(async () => 3),
        search: vi.fn(async () => ({ count: 1, results: [] })),
        isEmpty: vi.fn(async () => false),
        shutdown: vi.fn(async () => undefined),
        loadCheckpoints: vi.fn(async () => {
            throw new Error("broken");
        }),
        getStats: vi.fn(async () => ({ eventCount: 2 })),
    };
    const module = {
        Seshat: vi.fn(
            class {
                public constructor(indexPath: string, config: { passphrase: string }) {
                    opened.push(`${indexPath}:${config.passphrase}`);
                    return index;
                }
            },
        ),
        SeshatRecovery: vi.fn(),
        ReindexError: FakeReindexError,
    } as unknown as SeshatModule;
    return { module, index, opened };
}

describe("SeshatOperations", () => {
    let dir: string;
    let id = 0;
    const request = (name: string, args: unknown[] = [], extra: Partial<SeshatRequest> = {}): SeshatRequest => ({
        id: ++id,
        name,
        args,
        eventStorePath: dir,
        ...extra,
    });

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), "aether-seshat-"));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("opens the index with the passphrase it is given, then answers with it", async () => {
        const { module, index, opened } = fakeModule();
        const operations = new SeshatOperations(async () => module);

        expect(await operations.handle(request("supportsEventIndexing"))).toMatchObject({ reply: true });
        expect(await operations.handle(request("isEventIndexEmpty"))).toMatchObject({ reply: true });
        const init = request("initEventIndex", ["@a:x", "DEVICE"], { passphrase: "secret" });
        expect(await operations.handle(init)).toEqual({ id: init.id, reply: undefined });
        expect(opened).toEqual([`${dir}:secret`]);

        await operations.handle(request("addEventToIndex", [{ event_id: "$a" }, {}]));
        expect(index.addEvent).toHaveBeenCalledWith({ event_id: "$a" }, {});
        expect(await operations.handle(request("commitLiveEvents"))).toMatchObject({ reply: 3 });
        expect(await operations.handle(request("isEventIndexEmpty"))).toMatchObject({ reply: false });
        expect(await operations.handle(request("getStats"))).toMatchObject({ reply: { eventCount: 2 } });
        // A second open keeps the index already open.
        await operations.handle(request("initEventIndex", ["@a:x", "DEVICE"], { passphrase: "secret" }));
        expect(opened).toHaveLength(1);

        await operations.handle(request("closeEventIndex"));
        expect(index.shutdown).toHaveBeenCalledOnce();
        expect(await operations.handle(request("getStats"))).toMatchObject({ reply: 0 });
    });

    it("answers with the error a request failed with, and a fallback where the renderer expects one", async () => {
        const { module } = fakeModule();
        const operations = new SeshatOperations(async () => module);
        await operations.handle(request("initEventIndex", ["@a:x", "D"], { passphrase: "p" }));

        expect(await operations.handle(request("loadCheckpoints"))).toMatchObject({ reply: [] });
        const unknown = request("nope");
        expect(await operations.handle(unknown)).toEqual({
            id: unknown.id,
            error: { message: "Unknown IPC Call: nope" },
        });
    });

    it("reports indexing as unsupported when the native module is not installed", async () => {
        const operations = new SeshatOperations(async () => null);
        expect(await operations.handle(request("supportsEventIndexing"))).toMatchObject({ reply: false });
        expect(await operations.handle(request("initEventIndex", [], { passphrase: "p" }))).toMatchObject({
            error: { message: "Seshat isn't installed" },
        });
    });

    it("deletes the index's files", async () => {
        writeFileSync(path.join(dir, "a"), "");
        writeFileSync(path.join(dir, "b"), "");
        await new SeshatOperations(async () => null).handle(request("deleteEventIndex"));
        expect(readdirSync(dir)).toEqual([]);
    });
});
