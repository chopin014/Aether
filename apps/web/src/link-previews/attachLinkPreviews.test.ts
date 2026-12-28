// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventStatus, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk/src/matrix";
import { type RoomMessageEventContent } from "matrix-js-sdk/src/types";
import { createTestClient, mkRoom } from "test-utils";

import { uploadFile } from "../ContentMessages";
import { LocalRoom } from "../models/LocalRoom";
import { attachLinkPreviews, type LinkPreviewToSend } from "./attachLinkPreviews";
import { type LinkPreview } from "./LinkPreview";
import { makeEntry } from "./linkPreviewBundle";

vi.mock("../ContentMessages", () => ({ uploadFile: vi.fn() }));

const LINK = "https://example.org/a";
const file = { url: "mxc://example.org/enc", key: { k: "k" }, iv: "", hashes: {}, v: "v2" };

describe("attachLinkPreviews", () => {
    let client: MatrixClient;
    let room: Room;
    let shown: MatrixEvent[];
    const blob = new Blob(["picture"], { type: "image/webp" });
    const preview: LinkPreview = { title: "A page", image: { blob, width: 960, height: 540 } };

    const message = (body = `See ${LINK}`): RoomMessageEventContent =>
        ({ msgtype: "m.text", body }) as RoomMessageEventContent;
    const entries = (content: object): Record<string, unknown>[] =>
        (content as Record<string, Record<string, unknown>[]>)["m.url_previews"];
    const attach = async (
        previews: LinkPreviewToSend[] | undefined,
        content = message(),
        options = {},
    ): Promise<[boolean, RoomMessageEventContent]> => [
        await attachLinkPreviews(client, room, previews, content, options),
        content,
    ];

    beforeEach(() => {
        client = createTestClient();
        room = mkRoom(client, "!room:example.org");
        shown = [];
        room.hasEncryptionStateEvent = vi.fn().mockReturnValue(true);
        room.addPendingEvent = vi.fn((event) => void shown.push(event));
        room.updatePendingEvent = vi.fn();
        room.removePendingEvent = vi.fn();
        vi.mocked(uploadFile)
            .mockReset()
            .mockResolvedValue({ file } as never);
    });
    afterEach(() => vi.useRealTimers());

    it("sends a message that says nothing about previews as it is", async () => {
        const [cancelled, content] = await attach(undefined);
        expect(cancelled).toBe(false);
        expect(content).toEqual(message());
        expect(shown).toHaveLength(0);
    });

    it("sends the preview with its picture encrypted, under both names", async () => {
        const [cancelled, content] = await attach([{ url: LINK, made: preview }]);
        expect(cancelled).toBe(false);
        expect(uploadFile).toHaveBeenCalledWith(client, room.roomId, blob, undefined, expect.any(AbortController));
        expect(entries(content)).toEqual([
            expect.objectContaining({
                "matrix:matched_url": LINK,
                "og:title": "A page",
                "matrix:image:encrypted": file,
            }),
        ]);
        expect(content).toHaveProperty(["com.beeper.linkpreviews", 0, "matched_url"], LINK);
        // Where the picture is on this device is of no use to anyone else.
        expect(JSON.stringify(content)).not.toContain("blob:");
    });

    it("never sends a picture openly to an encrypted conversation", async () => {
        vi.mocked(uploadFile).mockResolvedValue({ url: "mxc://example.org/open" });
        const [, content] = await attach([{ url: LINK, made: preview }]);
        expect(entries(content)[0]).toMatchObject({ "og:title": "A page" });
        expect(JSON.stringify(content)).not.toContain("mxc://");
    });

    it("sends the preview without its picture when that cannot be uploaded", async () => {
        vi.mocked(uploadFile).mockRejectedValue(new Error("Too large"));
        const [, content] = await attach([{ url: LINK, made: preview }]);
        expect(entries(content)[0]).not.toHaveProperty("matrix:image:encrypted");
        expect(entries(content)[0]).toHaveProperty("og:title");
    });

    it("sends the message without a picture that takes too long, and the ones after it", async () => {
        vi.useFakeTimers();
        vi.mocked(uploadFile).mockReturnValue(new Promise(() => {}));
        const first = attach([{ url: LINK, made: preview }]);
        const second = attach(undefined, message("Second"));
        await vi.advanceTimersByTimeAsync(10_000);
        const [cancelled, content] = await first;
        expect(cancelled).toBe(false);
        expect(entries(content)[0]).toHaveProperty("og:title");
        expect(entries(content)[0]).not.toHaveProperty("matrix:image:encrypted");
        expect(vi.mocked(uploadFile).mock.lastCall![4]!.signal.aborted).toBe(true);
        await vi.advanceTimersByTimeAsync(10);
        await expect(second).resolves.toEqual([false, message("Second")]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it("downloads a picture that is elsewhere, up to a limit", async () => {
        const fetch = vi.spyOn(globalThis, "fetch");
        const elsewhere = { title: "A page", image: { src: "https://m/a.png", width: 960, height: 540 } };
        fetch.mockResolvedValueOnce(new Response("picture", { headers: { "content-type": "image/png" } }));
        const [, content] = await attach([{ url: LINK, made: elsewhere }]);
        expect(entries(content)[0]).toMatchObject({ "matrix:image:encrypted": file, "og:image:type": "image/png" });

        const large = { headers: { "content-length": "9000000" } };
        fetch.mockResolvedValueOnce(new Response("picture", large));
        const [, without] = await attach([{ url: LINK, made: elsewhere }]);
        expect(entries(without)[0]).not.toHaveProperty("matrix:image:encrypted");
        fetch.mockRestore();
    });

    it("shows the message with its preview while the picture is uploaded", async () => {
        const upload = Promise.withResolvers<never>();
        vi.mocked(uploadFile).mockReturnValue(upload.promise);
        const sending = attach([{ url: LINK, made: preview }]);
        await vi.waitFor(() => expect(uploadFile).toHaveBeenCalled());
        expect(entries(shown[0].getContent())[0]).toMatchObject({ "og:title": "A page" });
        expect(room.updatePendingEvent).toHaveBeenCalledWith(shown[0], EventStatus.ENCRYPTING);
        expect(room.removePendingEvent).not.toHaveBeenCalled();
        upload.resolve({ file } as never);
        await sending;
        expect(room.removePendingEvent).toHaveBeenCalledWith(shown[0].getId());
    });

    it("does not send a message that was cancelled meanwhile", async () => {
        vi.mocked(uploadFile).mockImplementation(async (_client, _room, _file, _progress, abort) => {
            shown[0].setStatus(EventStatus.CANCELLED);
            abort!.signal.throwIfAborted();
            return {};
        });
        const [cancelled] = await attach([{ url: LINK, made: preview }]);
        expect(cancelled).toBe(true);
        expect(room.removePendingEvent).not.toHaveBeenCalled();
    });

    it("waits a little for a preview that is still being made in an encrypted conversation", async () => {
        const [, content] = await attach([{ url: LINK, making: Promise.resolve({ title: "Just in time" }) }]);
        expect(entries(content)[0]).toMatchObject({ "og:title": "Just in time" });

        vi.useFakeTimers();
        const late = attach([{ url: LINK, making: new Promise(() => {}) }]);
        await vi.advanceTimersByTimeAsync(2600);
        expect(entries((await late)[1])).toEqual([{ "matrix:matched_url": LINK }]);
    });

    it("says that a page has none, and leaves one that could not be reached to others", async () => {
        const [, none] = await attach([{ url: LINK, made: null }]);
        expect(entries(none)).toEqual([]);
        const [, failed] = await attach([{ url: LINK, making: Promise.reject(new Error("Offline")) }]);
        expect(entries(failed)).toEqual([{ "matrix:matched_url": LINK }]);
    });

    it("lets the homeserver find out in a conversation that is not encrypted", async () => {
        room.hasEncryptionStateEvent = vi.fn().mockReturnValue(false);
        vi.mocked(uploadFile).mockResolvedValue({ url: "mxc://example.org/open" });
        const [, none] = await attach([{ url: LINK, made: null }]);
        expect(entries(none)).toEqual([{ "matrix:matched_url": LINK }]);
        const [, made] = await attach([{ url: LINK, made: preview }]);
        expect(entries(made)[0]).toMatchObject({ "og:image": "mxc://example.org/open" });
    });

    it("leaves out links that are not in what is sent, and more than a few", async () => {
        const urls = Array.from({ length: 7 }, (_, i) => `https://example.org/${i}`);
        const previews = [LINK, ...urls].map((url) => ({ url, made: { title: url } }));
        const [, content] = await attach(previews, message(urls.join(" ")));
        expect(entries(content).map((entry) => entry["og:title"])).toEqual(urls.slice(0, 5));
    });

    it("sends the previews of an edited message again as they were", async () => {
        const sent = makeEntry(LINK, { title: "Before" }, undefined);
        const [, content] = await attach([{ url: LINK, sent }], message(), { edited: true });
        expect(entries(content)).toEqual([sent.stable]);
        expect(shown).toHaveLength(0);
        expect(uploadFile).not.toHaveBeenCalled();
    });

    it("does not show the new version of an edited message until it is sent", async () => {
        await attach([{ url: LINK, made: preview }], message(), { edited: true });
        expect(shown).toHaveLength(0);
    });

    it("keeps messages in the order they were sent in", async () => {
        const upload = Promise.withResolvers<never>();
        vi.mocked(uploadFile).mockReturnValueOnce(upload.promise);
        const order: string[] = [];
        const first = attach([{ url: LINK, made: preview }]).then(() => order.push("first"));
        await vi.waitFor(() => expect(uploadFile).toHaveBeenCalled());
        const second = attach(undefined, message("Second")).then(() => order.push("second"));
        const third = attach([{ url: LINK, made: { title: "C" } }]).then(() => order.push("third"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(order).toEqual([]);
        upload.resolve({ file } as never);
        await Promise.all([first, second, third]);
        expect(order).toEqual(["first", "second", "third"]);
        // Nothing is left to wait for.
        await vi.waitFor(async () => {
            shown = [];
            await attach(undefined);
            expect(shown).toHaveLength(0);
        });
    });

    it("keeps that order also while it finds out whether the conversation is encrypted", async () => {
        room.hasEncryptionStateEvent = vi.fn().mockReturnValue(false);
        const checking = Promise.withResolvers<boolean>();
        vi.spyOn(client.getCrypto()!, "isEncryptionEnabledInRoom").mockReturnValue(checking.promise);
        const order: string[] = [];
        const first = attach([{ url: LINK, made: { title: "A" } }]).then(() => order.push("first"));
        const second = attach(undefined, message("Second")).then(() => order.push("second"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(order).toEqual([]);
        expect(shown.map((event) => event.getContent().body)).toEqual([`See ${LINK}`, "Second"]);
        checking.resolve(true);
        await Promise.all([first, second]);
        expect(order).toEqual(["first", "second"]);
    });

    it("does not let a message go first because its previews failed", async () => {
        const upload = Promise.withResolvers<never>();
        vi.mocked(uploadFile).mockReturnValueOnce(upload.promise);
        const order: string[] = [];
        const first = attach([{ url: LINK, made: preview }]).then(() => order.push("first"));
        await vi.waitFor(() => expect(uploadFile).toHaveBeenCalled());
        room.hasEncryptionStateEvent = vi.fn().mockReturnValue(false);
        vi.spyOn(client.getCrypto()!, "isEncryptionEnabledInRoom").mockRejectedValue(new Error("Broken"));
        const second = attach([{ url: LINK, made: { title: "B" } }]).then(() => order.push("second"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(order).toEqual([]);
        upload.resolve({ file } as never);
        await Promise.all([first, second]);
        expect(order).toEqual(["first", "second"]);
    });

    it("sends the message without previews when it cannot find out whether the conversation is encrypted", async () => {
        vi.useFakeTimers();
        room.hasEncryptionStateEvent = vi.fn().mockReturnValue(false);
        vi.spyOn(client.getCrypto()!, "isEncryptionEnabledInRoom").mockReturnValue(new Promise(() => {}));
        const sending = attach([{ url: LINK, made: preview }]);
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(sending).resolves.toEqual([false, message()]);
        expect(uploadFile).not.toHaveBeenCalled();
    });

    it("sends no pictures before there is a conversation", async () => {
        room = Object.assign(Object.create(LocalRoom.prototype), {
            roomId: "local+1",
            hasEncryptionStateEvent: () => true,
        });
        const [, content] = await attach([{ url: LINK, made: preview }]);
        expect(entries(content)[0]).toMatchObject({ "og:title": "A page" });
        expect(uploadFile).not.toHaveBeenCalled();
    });
});
