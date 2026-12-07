/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
    DirectShareStore,
    FREE_SPACE_MARGIN,
    PARTIAL_SUFFIX,
    safeFileName,
    safeRelativePath,
} from "./direct-share-store.js";

let dir: string;
let downloads: string;
let store: DirectShareStore;

function newStore(): DirectShareStore {
    return new DirectShareStore(path.join(dir, "registry.json"), () => downloads);
}

beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "direct-share-"));
    downloads = path.join(dir, "Downloads");
    store = newStore();
});

afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
});

function sha(bytes: Uint8Array): Buffer {
    return createHash("sha256").update(bytes).digest();
}

async function makeModpack(): Promise<string> {
    const pack = path.join(dir, "ModPack");
    await fs.mkdir(path.join(pack, "mods"), { recursive: true });
    await fs.mkdir(path.join(pack, "config"), { recursive: true });
    await fs.writeFile(path.join(pack, "mods", "b.jar"), "bbbbbbbbbb");
    await fs.writeFile(path.join(pack, "mods", "a.jar"), "aaaaa");
    await fs.writeFile(path.join(pack, "config", "empty.cfg"), "");
    await fs.writeFile(path.join(pack, "options.txt"), "o");
    return pack;
}

describe("safe names", () => {
    it("keeps ordinary names", () => {
        expect(safeFileName("ModPack 1.2.zip")).toBe("ModPack 1.2.zip");
        expect(safeRelativePath("mods/sodium-0.5.jar")).toBe("mods/sodium-0.5.jar");
    });

    it("refuses paths that leave the bundle", () => {
        expect(safeRelativePath("../evil")).toBeNull();
        expect(safeRelativePath("mods/../../evil")).toBeNull();
        expect(safeRelativePath("/etc/passwd")).toBeNull();
        expect(safeRelativePath("mods//a")).toBeNull();
        expect(safeFileName("..")).toBeNull();
    });

    it("makes names safe on Windows", () => {
        expect(safeFileName("a:b*c?.txt")).toBe("a_b_c_.txt");
        expect(safeFileName("CON.txt")).toBe("_CON.txt");
        expect(safeFileName("name. ")).toBe("name");
        expect(safeFileName("back\\slash")).toBe("back_slash");
    });

    it("shortens very long names but keeps the extension", () => {
        const name = safeFileName(`${"x".repeat(300)}.zip`)!;
        expect(name.length).toBe(200);
        expect(name.endsWith(".zip")).toBe(true);
    });
});

describe("DirectShareStore", () => {
    it("shares a folder as its files in a fixed order, and reads across files", async () => {
        const bundle = (await store.addPath(await makeModpack()))!;
        expect(bundle.kind).toBe("folder");
        expect(bundle.name).toBe("ModPack");
        expect(bundle.files).toEqual([
            { path: "config/empty.cfg", size: 0 },
            { path: "mods/a.jar", size: 5 },
            { path: "mods/b.jar", size: 10 },
            { path: "options.txt", size: 1 },
        ]);
        expect(bundle.size).toBe(16);
        const bytes = await store.read(bundle.id, 3, 10);
        expect(Buffer.from(bytes).toString()).toBe("aabbbbbbbb");
        expect(Buffer.from(await store.read(bundle.id, 0, 16)).toString()).toBe("aaaaabbbbbbbbbbo");
    });

    it("hashes each piece", async () => {
        const bundle = (await store.addPath(await makeModpack()))!;
        const hashes = await store.hash(bundle.id, 8);
        expect(hashes.length).toBe(64);
        expect(Buffer.from(hashes.subarray(0, 32))).toEqual(sha(Buffer.from("aaaaabbb")));
        expect(Buffer.from(hashes.subarray(32))).toEqual(sha(Buffer.from("bbbbbbbo")));
    });

    it("refuses reads outside the bundle", async () => {
        const bundle = (await store.addPath(await makeModpack()))!;
        await expect(store.read(bundle.id, 10, 7)).rejects.toThrow("direct-share:io");
        await expect(store.read(bundle.id, -1, 2)).rejects.toThrow("direct-share:io");
        await expect(store.read("nope", 0, 1)).rejects.toThrow("direct-share:unknown");
    });

    it("notices a shared file that changed", async () => {
        const file = path.join(dir, "world.zip");
        await fs.writeFile(file, "12345");
        const bundle = (await store.addPath(file))!;
        expect(bundle.kind).toBe("file");
        await fs.writeFile(file, "123456");
        await expect(store.read(bundle.id, 0, 5)).rejects.toThrow("direct-share:changed");
    });

    it("downloads into a temporary name, then finishes under the real one", async () => {
        const source = (await store.addPath(await makeModpack()))!;
        const hashes = await store.hash(source.id, 8);
        const download = await store.createDownload(source.name, "folder", source.files);
        expect(download.location).toBe(path.join(downloads, `ModPack${PARTIAL_SUFFIX}`));
        expect(download.complete).toBe(false);

        // Pieces arrive in any order.
        await store.write(download.id, 8, await store.read(source.id, 8, 8));
        expect(await store.verify(download.id, 8, hashes)).toEqual([0]);
        await store.write(download.id, 0, await store.read(source.id, 0, 8));
        expect(await store.verify(download.id, 8, hashes)).toEqual([]);

        const finished = await store.finish(download.id);
        expect(finished.location).toBe(path.join(downloads, "ModPack"));
        expect(await fs.readFile(path.join(downloads, "ModPack", "mods", "b.jar"), "utf8")).toBe("bbbbbbbbbb");
        expect((await fs.stat(path.join(downloads, "ModPack", "config", "empty.cfg"))).size).toBe(0);
    });

    it("picks a free name when the download's name is taken", async () => {
        await fs.mkdir(downloads, { recursive: true });
        await fs.writeFile(path.join(downloads, "world.zip"), "old");
        const first = await store.createDownload("world.zip", "file", [{ path: "world.zip", size: 3 }]);
        const second = await store.createDownload("world.zip", "file", [{ path: "world.zip", size: 3 }]);
        expect(path.basename(first.location)).toBe(`world (1).zip${PARTIAL_SUFFIX}`);
        expect(path.basename(second.location)).toBe(`world (2).zip${PARTIAL_SUFFIX}`);
        await store.write(first.id, 0, new TextEncoder().encode("new"));
        expect(path.basename((await store.finish(first.id)).location)).toBe("world (1).zip");
        expect(await fs.readFile(path.join(downloads, "world.zip"), "utf8")).toBe("old");
    });

    it("refuses downloads with unsafe or clashing paths", async () => {
        await expect(store.createDownload("x", "folder", [{ path: "../x", size: 1 }])).rejects.toThrow(
            "direct-share:io",
        );
        await expect(
            store.createDownload("x", "folder", [
                { path: "a", size: 1 },
                { path: "A", size: 1 },
            ]),
        ).rejects.toThrow("direct-share:io");
        await expect(
            store.createDownload("x", "folder", [
                { path: "a", size: 1 },
                { path: "a/b", size: 1 },
            ]),
        ).rejects.toThrow("direct-share:io");
        await expect(store.createDownload("..", "file", [{ path: "..", size: 1 }])).rejects.toThrow("direct-share:io");
    });

    it("refuses a download bigger than the free space", async () => {
        const free = (await store.freeSpace())!;
        await expect(
            store.createDownload("huge.bin", "file", [{ path: "huge.bin", size: free - FREE_SPACE_MARGIN + 1 }]),
        ).rejects.toThrow("direct-share:no_space");
    });

    it("deletes an unfinished download when it is removed", async () => {
        const download = await store.createDownload("world.zip", "file", [{ path: "world.zip", size: 3 }]);
        await store.remove(download.id);
        await expect(fs.stat(download.location)).rejects.toThrow();
        expect(await store.list()).toEqual([]);
    });

    it("remembers bundles and their state across restarts", async () => {
        const bundle = (await store.addPath(await makeModpack()))!;
        await store.setState(bundle.id, '{"x":1}');
        const again = newStore();
        const [restored] = await again.list();
        expect(restored.id).toBe(bundle.id);
        expect(restored.state).toBe('{"x":1}');
        expect(Buffer.from(await again.read(bundle.id, 0, 5)).toString()).toBe("aaaaa");
    });
});
