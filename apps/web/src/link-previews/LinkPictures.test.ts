// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import encrypt from "matrix-encrypt-attachment";
import { type EncryptedFile } from "matrix-js-sdk/src/types";
import { createTestClient, stubClient } from "test-utils";

import { LinkPictures, MAX_PICTURE_BYTES, showPictures } from "./LinkPictures";

const file = (name: string): never =>
    ({ url: `mxc://example.org/${name}`, key: {}, iv: "", hashes: {}, v: "v2" }) as never;

describe("LinkPictures", () => {
    let pictures: LinkPictures;
    let fetch: MockInstance<typeof globalThis.fetch>;
    let decrypt: MockInstance<typeof encrypt.decryptAttachment>;
    const revoke = vi.spyOn(URL, "revokeObjectURL");
    const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve));

    beforeEach(() => {
        stubClient();
        pictures = new LinkPictures();
        revoke.mockClear();
        fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("x"));
        decrypt = vi.spyOn(encrypt, "decryptAttachment").mockImplementation(async (data) => data);
    });
    afterEach(() => {
        vi.useRealTimers();
        fetch.mockRestore();
        decrypt.mockRestore();
    });

    it("decrypts a picture", async () => {
        decrypt.mockRestore();
        const { data, info } = await encrypt.encryptAttachment(new TextEncoder().encode("secret").buffer);
        fetch.mockResolvedValue(new Response(data));
        const add = vi.spyOn(pictures, "add");
        await pictures.load({ ...info, url: "mxc://example.org/real" } as EncryptedFile, "image/webp");
        await expect(add.mock.lastCall![1].text()).resolves.toBe("secret");
        expect(add.mock.lastCall![1].type).toBe("image/webp");
    });

    it("does so once", async () => {
        expect(pictures.get(file("a"))).toBeUndefined();
        const [one, two] = await Promise.all([pictures.load(file("a"), "image/webp"), pictures.load(file("a"))]);
        expect(one).toBe(two);
        expect(pictures.get(file("a"))).toBe(one);
        await expect(pictures.load(file("a"))).resolves.toBe(one);
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("tries again after a failure", async () => {
        fetch.mockRejectedValueOnce(new Error("Offline"));
        await expect(pictures.load(file("a"))).rejects.toThrow("Offline");
        fetch.mockResolvedValueOnce(new Response("", { status: 404 }));
        await expect(pictures.load(file("a"))).rejects.toThrow("404");
        await expect(pictures.load(file("a"))).resolves.toMatch(/^blob:/);
    });

    it("stops downloading one that is too large, and does not try it again", async () => {
        let sent = 0;
        const stream = new ReadableStream({
            pull: (controller) => {
                sent += 1024 * 1024;
                controller.enqueue(new Uint8Array(1024 * 1024));
            },
        });
        fetch.mockResolvedValue(new Response(stream));
        await expect(pictures.load(file("a"))).rejects.toThrow("Too large");
        expect(sent).toBeLessThan(2 * MAX_PICTURE_BYTES);
        await expect(pictures.load(file("a"))).rejects.toThrow("Too large");
        expect(fetch).toHaveBeenCalledOnce();
    });

    it("downloads only a few at a time, and none forever", async () => {
        const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
            const stop = new AbortController();
            setTimeout(() => stop.abort(new Error("Took too long")), ms);
            return stop.signal;
        });
        vi.useFakeTimers();
        fetch.mockImplementation(
            (_url, options) =>
                new Promise((_resolve, reject) => {
                    options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason));
                }),
        );
        const all = Array.from({ length: 6 }, (_, i) => pictures.load(file(`${i}`)).catch((e: Error) => e.message));
        await vi.advanceTimersByTimeAsync(0);
        expect(fetch).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(fetch).toHaveBeenCalledTimes(6);
        await vi.advanceTimersByTimeAsync(20_000);
        await expect(Promise.all(all)).resolves.toEqual(Array(6).fill("Took too long"));
        timeout.mockRestore();
    });

    it("lets go of the ones used longest ago", () => {
        const first = pictures.add("mxc://example.org/0", new Blob());
        for (let i = 1; i < 101; i++) pictures.add(`mxc://example.org/${i}`, new Blob());
        expect(pictures.get(file("0"))).toBeUndefined();
        expect(revoke).toHaveBeenCalledExactlyOnceWith(first);
    });

    it("keeps fewer when they are large", () => {
        const large = (): Blob => Object.defineProperty(new Blob(), "size", { value: 30 * 1024 * 1024 });
        for (const name of ["0", "1", "2"]) pictures.add(`mxc://example.org/${name}`, large());
        expect(["0", "1", "2"].map((name) => !!pictures.get(file(name)))).toEqual([false, true, true]);
    });

    it("gives a picture that was made here one address, which is taken back with the others", () => {
        const blob = new Blob(["x"]);
        const url = pictures.of(blob);
        expect(pictures.of(blob)).toBe(url);
        for (let i = 0; i < 100; i++) pictures.of(new Blob());
        expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
        // It can still be shown again, as whoever has the preview has the picture.
        expect(pictures.of(blob)).toMatch(/^blob:/);
    });

    it("forgets everything, also what is still being downloaded", async () => {
        const url = pictures.add("mxc://example.org/a", new Blob());
        const download = Promise.withResolvers<Response>();
        fetch.mockReturnValue(download.promise);
        const loading = pictures.load(file("b"));
        await settle();
        pictures.clear();
        expect(fetch.mock.lastCall![1]!.signal!.aborted).toBe(true);
        download.resolve(new Response("x"));
        await expect(loading).rejects.toThrow();
        expect(revoke).toHaveBeenCalledWith(url);
        expect(pictures.get(file("a"))).toBeUndefined();
        expect(pictures.get(file("b"))).toBeUndefined();
    });
});

describe("showPictures", () => {
    const client = createTestClient();
    const onReady = vi.fn();

    it("asks the homeserver for smaller versions, and for nothing when media is hidden", () => {
        const preview = { icon: "mxc://a/icon", image: { mxc: "mxc://a/b", width: 1200, height: 630 } };
        const shown = showPictures(preview, { client, visible: true, onReady });
        expect(shown.icon).toBeTruthy();
        expect(shown.picture).toMatchObject({ src: expect.any(String), width: 1200, height: 630 });
        expect(showPictures(preview, { client, visible: false, onReady })).toMatchObject({
            icon: undefined,
            picture: { src: undefined, width: 1200 },
        });
        const own = { icon: "data:image/webp;base64,AAAA" };
        expect(showPictures(own, { client, visible: false, onReady })).toEqual({ ...own, picture: undefined });
    });

    it("shows a picture's place when it cannot be decrypted", async () => {
        const load = vi.spyOn(LinkPictures.instance, "load").mockRejectedValue(new Error("Broken"));
        const image = { file: file("broken"), width: 10, height: 10 };
        expect(showPictures({ image }, { client, visible: true, onReady }).picture).toMatchObject({ src: undefined });
        await new Promise((resolve) => setTimeout(resolve));
        expect(load).toHaveBeenCalledOnce();
        expect(onReady).not.toHaveBeenCalled();
    });

    it("shows a picture that was made here", () => {
        const image = { blob: new Blob(["x"]), width: 10, height: 10 };
        expect(showPictures({ image }, { client, visible: true, onReady }).picture!.src).toMatch(/^blob:/);
    });
});
