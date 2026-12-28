import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { serveMedia } from "./direct-share-media.js";
import { DirectShareStore } from "./direct-share-store.js";

let dir: string;
let store: DirectShareStore;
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
        store = new DirectShareStore(path.join(dir, "registry.json"), () => path.join(dir, "Downloads"));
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

    it("serves nothing but videos that are all here and as they were shared", async () => {
        expect((await ask(await share("page.html"))).status).toBe(404);
        expect((await ask(await share("image.svg"))).status).toBe(404);
        expect((await ask("unknown")).status).toBe(404);
        expect((await ask("%")).status).toBe(404);

        const folder = path.join(dir, "folder.mp4");
        await fs.mkdir(folder);
        await fs.writeFile(path.join(folder, "clip.mp4"), VIDEO);
        expect((await ask((await store.addPath(folder))!.id)).status).toBe(404);

        const partial = await store.createDownload("clip.mp4", "file", [{ path: "clip.mp4", size: 10 }]);
        expect((await ask(partial.id)).status).toBe(404);
        await store.finish(partial.id);
        expect((await ask(partial.id)).status).toBe(200);

        const id = await share("edited.mp4");
        await fs.writeFile(path.join(dir, "edited.mp4"), "something else");
        expect((await ask(id)).status).toBe(404);
    });

    it("answers only its own address, and only to being read", async () => {
        const id = await share("clip.mp4");
        expect((await serveMedia(store, new Request(`aether-media://elsewhere/${id}`))).status).toBe(404);
        expect((await ask(id, undefined, { method: "POST" })).status).toBe(404);
    });
});
