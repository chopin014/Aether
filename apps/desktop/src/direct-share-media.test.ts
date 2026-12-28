import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { serveMedia } from "./direct-share-media.js";
import { DirectShareStore } from "./direct-share-store.js";

let dir: string;
let store: DirectShareStore;
const wanted = vi.fn<(id: string, offsets: number[]) => void>();
/** Longer than one read, so that a whole answer takes several. */
const VIDEO = Uint8Array.from({ length: 1_300_000 }, (_, i) => (i * 31 + (i >> 9)) & 0xff);

async function share(name: string, bytes = VIDEO): Promise<string> {
    await fs.writeFile(path.join(dir, name), bytes);
    return (await store.addPath(path.join(dir, name)))!.id;
}

function ask(id: string, range?: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = range ? { Range: range } : {};
    return serveMedia(store, new Request(`aether-media://direct-share/${id}`, { headers, ...init }));
}

const bytesOf = async (response: Response): Promise<Buffer> => Buffer.from(await response.arrayBuffer());

describe("serveMedia", () => {
    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), "direct-share-media-"));
        wanted.mockClear();
        store = new DirectShareStore(path.join(dir, "registry.json"), () => path.join(dir, "Downloads"), wanted);
    });

    afterEach(async () => {
        await fs.rm(dir, { recursive: true, force: true });
    });

    it("serves a whole video as video, and as nothing else", async () => {
        const response = await ask(await share("clip.MP4"));
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("video/mp4");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("content-length")).toBe(String(VIDEO.length));
        expect((await bytesOf(response)).equals(VIDEO)).toBe(true);
    });

    it.each([
        ["bytes=0-", 0, 1_299_999],
        ["bytes=1000-1999", 1000, 1999],
        ["bytes=1299000-9999999", 1_299_000, 1_299_999],
        ["bytes=-500", 1_299_500, 1_299_999],
    ])("serves the part that %s asks for", async (range, start, end) => {
        const response = await ask(await share("clip.webm"), range);
        expect(response.status).toBe(206);
        expect(response.headers.get("content-range")).toBe(`bytes ${start}-${end}/1300000`);
        expect((await bytesOf(response)).equals(VIDEO.subarray(start, end + 1))).toBe(true);
    });

    it("refuses a part that is not there", async () => {
        const response = await ask(await share("clip.mp4"), "bytes=1300000-");
        expect(response.status).toBe(416);
        expect(response.headers.get("content-range")).toBe("bytes */1300000");
        expect((await ask(await share("empty.mp4", new Uint8Array()))).status).toBe(416);
    });

    it("stops reading when the player goes away", async () => {
        const response = await ask(await share("clip.mp4"));
        const reader = response.body!.getReader();
        await reader.read();
        await expect(reader.cancel()).resolves.toBeUndefined();
        await expect(fs.rm(path.join(dir, "clip.mp4"))).resolves.toBeUndefined();
    });

    it("serves nothing but videos that are as they were shared", async () => {
        expect((await ask(await share("page.html"))).status).toBe(404);
        expect((await ask(await share("image.svg"))).status).toBe(404);
        expect((await ask("unknown")).status).toBe(404);
        expect((await ask("%")).status).toBe(404);

        const folder = path.join(dir, "folder.mp4");
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, "clip.mp4"), VIDEO);
        expect((await ask((await store.addPath(folder))!.id)).status).toBe(404);

        const id = await share("edited.mp4");
        await fs.writeFile(path.join(dir, "edited.mp4"), "something else");
        expect((await ask(id)).status).toBe(404);
    });

    describe("for a video that is still being downloaded", () => {
        const PIECE = 100_000;
        let id: string;
        const write = (from: number, to: number): Promise<void> => store.write(id, from, VIDEO.slice(from, to));

        beforeEach(async () => {
            ({ id } = await store.createDownload("clip.mp4", "file", [{ path: "clip.mp4", size: VIDEO.length }]));
        });

        it("serves what is here at once, and the rest as it comes, whatever the order", async () => {
            await write(0, PIECE);
            const response = await ask(id);
            expect(response.headers.get("content-length")).toBe(String(VIDEO.length));
            const reader = response.body!.getReader();
            expect((await reader.read()).value).toHaveLength(PIECE);
            await vi.waitFor(() => expect(wanted).toHaveBeenLastCalledWith(id, [PIECE]));

            const rest: Uint8Array[] = [];
            const reading = (async (): Promise<void> => {
                for (let part = await reader.read(); !part.done; part = await reader.read()) rest.push(part.value);
            })();
            // A gap is never filled in with what is not there.
            await write(2 * PIECE, VIDEO.length);
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(rest).toEqual([]);
            await write(PIECE, 2 * PIECE);
            await reading;
            expect(Buffer.concat(rest).equals(VIDEO.subarray(PIECE))).toBe(true);
        });

        it("says what every player waits for, the last one first, until it goes away", async () => {
            const start = (await ask(id)).body!.getReader();
            const first = start.read();
            await vi.waitFor(() => expect(wanted).toHaveBeenLastCalledWith(id, [0]));
            const end = (await ask(id, "bytes=1200000-")).body!.getReader();
            const last = end.read();
            await vi.waitFor(() => expect(wanted).toHaveBeenLastCalledWith(id, [1_200_000, 0]));
            await end.cancel();
            await expect(last).resolves.toMatchObject({ done: true });

            void (await ask(id, "bytes=500000-")).body!.getReader().read();
            await vi.waitFor(() => expect(wanted).toHaveBeenLastCalledWith(id, [500_000, 0]));
            await write(0, 10);
            await expect(first).resolves.toMatchObject({ done: false });
        });

        it("goes on when the download is finished and gets its final name", async () => {
            const reader = (await ask(id, "bytes=0-")).body!.getReader();
            const first = reader.read();
            await write(0, VIDEO.length);
            await store.finish(id);
            const parts = [(await first).value!];
            for (let part = await reader.read(); !part.done; part = await reader.read()) parts.push(part.value);
            expect(Buffer.concat(parts).equals(VIDEO)).toBe(true);
        });

        it("fails when the download is cancelled", async () => {
            const read = (await ask(id)).body!.getReader().read();
            // It fails before the check below gets to it.
            read.catch(() => {});
            await vi.waitFor(() => expect(wanted).toHaveBeenCalled());
            await store.remove(id);
            await expect(read).rejects.toThrow("direct-share:unknown");
        });

        it("knows after a restart what was here before", async () => {
            await write(PIECE, 3 * PIECE);
            const again = new DirectShareStore(path.join(dir, "registry.json"), () => dir, wanted);
            // The second and third pieces, and the last one, which is not a whole one here.
            const pieces = new Uint8Array([0b0110_0000, 0b0000_1000]);
            await again.setPieces(id, PIECE, pieces);
            const signal = new AbortController().signal;
            await expect(again.waitForBytes(id, PIECE + 5, signal)).resolves.toBe(2 * PIECE - 5);
            await expect(again.waitForBytes(id, 12 * PIECE, signal)).resolves.toBe(PIECE);
            void again.waitForBytes(id, 3 * PIECE, signal);
            await vi.waitFor(() => expect(wanted).toHaveBeenLastCalledWith(id, [3 * PIECE]));
            await expect(again.setPieces(id, 0, pieces)).rejects.toThrow("direct-share:io");
        });

        it("no longer serves a piece that turns out to be damaged on disk", async () => {
            await write(0, VIDEO.length);
            const signal = new AbortController().signal;
            await expect(store.waitForBytes(id, 0, signal)).resolves.toBe(VIDEO.length);
            await expect(store.verify(id, 650_000, new Uint8Array(64))).resolves.toEqual([0, 1]);
            void store.waitForBytes(id, 0, signal);
            await vi.waitFor(() => expect(wanted).toHaveBeenLastCalledWith(id, [0]));
        });
    });

    it("answers only its own address, and only to being read", async () => {
        const id = await share("clip.mp4");
        expect((await serveMedia(store, new Request(`aether-media://elsewhere/${id}`))).status).toBe(404);
        expect((await ask(id, undefined, { method: "POST" })).status).toBe(404);
    });
});
