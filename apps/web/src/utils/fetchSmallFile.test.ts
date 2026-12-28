import { beforeEach, describe, expect, it, vi } from "vitest";
import encrypt from "matrix-encrypt-attachment";
import { MatrixEvent } from "matrix-js-sdk/src/matrix";

import { fetchSmallFile } from "./fetchSmallFile";

const server = vi.hoisted(() => ({ respond: (): Response => new Response() }));
const uploads = vi.hoisted(() => new Map<string, Blob>());
vi.mock("../customisations/Media", () => ({
    mediaFromContent: (content: { url?: string; file?: { url: string } }) => ({
        srcMxc: content.file?.url ?? content.url,
        isEncrypted: !!content.file,
        downloadSource: async () => server.respond(),
    }),
}));
vi.mock("./UploadedMediaCache", () => ({ queryUploadedMediaCache: (mxc: string) => uploads.get(mxc) }));

function makeEvent(content: Record<string, unknown> = { url: "mxc://x/file" }): MatrixEvent {
    return new MatrixEvent({ type: "m.room.message", content: { msgtype: "m.file", body: "small.txt", ...content } });
}

const textOf = (data?: ArrayBuffer): string | undefined => data && new TextDecoder().decode(data);

describe("fetchSmallFile", () => {
    beforeEach(() => {
        uploads.clear();
    });

    it("gives a file up to the limit", async () => {
        server.respond = () => new Response("hello");
        expect(textOf(await fetchSmallFile(makeEvent(), 5))).toBe("hello");
        expect(await fetchSmallFile(makeEvent(), 4)).toBeUndefined();
    });

    it("stops a download that turns out larger than its message said", async () => {
        let sent = 0;
        const cancelled = vi.fn();
        server.respond = () =>
            new Response(
                new ReadableStream({
                    pull: (controller) => {
                        sent += 1000;
                        controller.enqueue(new Uint8Array(1000));
                    },
                    cancel: cancelled,
                }),
            );
        expect(await fetchSmallFile(makeEvent({ url: "mxc://x/file", info: { size: 1 } }), 5000)).toBeUndefined();
        expect(cancelled).toHaveBeenCalled();
        expect(sent).toBeLessThan(10_000);
    });

    it("downloads nothing of a file the server says is too large", async () => {
        const read = vi.fn();
        server.respond = () =>
            new Response(new ReadableStream({ pull: read }, { highWaterMark: 0 }), {
                headers: { "content-length": "9000000" },
            });
        expect(await fetchSmallFile(makeEvent(), 5000)).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
    });

    it("decrypts an encrypted file", async () => {
        const { data, info } = await encrypt.encryptAttachment(new TextEncoder().encode("secret").buffer);
        server.respond = () => new Response(data);
        const event = makeEvent({ file: { ...info, url: "mxc://x/encrypted" } });
        expect(textOf(await fetchSmallFile(event, 6))).toBe("secret");
        expect(await fetchSmallFile(event, 5)).toBeUndefined();
    });

    it("takes a file sent from here from memory", async () => {
        uploads.set("mxc://x/file", new Blob(["mine"]));
        server.respond = () => {
            throw new Error("not needed");
        };
        expect(textOf(await fetchSmallFile(makeEvent(), 4))).toBe("mine");
        expect(await fetchSmallFile(makeEvent(), 3)).toBeUndefined();
    });
});
