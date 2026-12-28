// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient, MatrixEvent } from "matrix-js-sdk/src/matrix";
import { createTestClient, mkEvent } from "test-utils";

import { devicePreviews } from "../../link-previews/devicePreview";
import { type LinkPreview } from "../../link-previews/LinkPreview";
import { type LinkPreviewToSend } from "../../link-previews/attachLinkPreviews";
import { UrlPreviewApi } from "../../modules/UrlPreviewApi";
import SettingsStore from "../../settings/SettingsStore";
import { ComposerLinkPreviewsViewModel } from "./ComposerLinkPreviewsViewModel";

vi.mock("../../link-previews/devicePreview", () => ({ devicePreviews: vi.fn() }));

const A = "https://example.org/a";
const B = "https://example.org/b";

describe("ComposerLinkPreviewsViewModel", () => {
    let client: MatrixClient;
    let vm: ComposerLinkPreviewsViewModel;
    let make: ReturnType<typeof vi.fn<(url: string) => Promise<LinkPreview | null>>>;

    const create = (content?: object): ComposerLinkPreviewsViewModel => {
        const editing = content && mkEvent({ event: true, type: "m.room.message", user: "@a:b", content });
        return (vm = new ComposerLinkPreviewsViewModel({
            client,
            modulePreviews: new UrlPreviewApi(),
            editing,
            roomId: "!a:b",
        }));
    };
    const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
    const shown = (): (string | undefined)[] => vm.getSnapshot().items.map(({ title, url }) => title ?? url);
    const type = (text: string, from = ""): void => {
        for (let i = from.length + 1; i <= text.length; i++) vm.setText(text.slice(0, i));
    };

    beforeEach(() => {
        vi.useFakeTimers();
        client = createTestClient();
        make = vi.fn(async (url) => ({ title: `Preview of ${url}` }));
        vi.mocked(devicePreviews).mockReturnValue(make);
    });
    afterEach(() => {
        vm.dispose();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("makes the preview of a link that was pasted at once", async () => {
        create().setText(`See ${A}`);
        expect(vm.getSnapshot().items).toEqual([expect.objectContaining({ url: A, loading: true })]);
        await settle();
        expect(shown()).toEqual([`Preview of ${A}`]);
        expect(vm.take()).toEqual([{ url: A, made: { title: `Preview of ${A}` } }]);
    });

    it("does not ask for half a link while it is being typed", async () => {
        create();
        type(A);
        expect(make).not.toHaveBeenCalled();
        type(`${A} `, A);
        expect(make).toHaveBeenCalledExactlyOnceWith(A);
        await settle();

        type(`${A} ${B}`, `${A} `);
        expect(make).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1000);
        expect(make).toHaveBeenLastCalledWith(B);
        expect(make).toHaveBeenCalledTimes(2);
    });

    it("sends the message without a preview that was removed, and does not make it again", async () => {
        create().setText(A);
        await settle();
        vm.remove(A);
        expect(shown()).toEqual([]);
        expect(vm.getSnapshot().changed).toBe(true);
        vm.setText(`${A} and more`);
        await settle();
        expect(shown()).toEqual([]);
        expect(vm.take()).toEqual([]);
        expect(make).toHaveBeenCalledOnce();

        // The next message starts from nothing.
        vm.setText("");
        vm.setText(A);
        await settle();
        expect(shown()).toHaveLength(1);
    });

    it("tells a page without a preview from one that could not be reached", async () => {
        make.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("Offline"));
        create().setText(`${A} ${B}`);
        await settle();
        expect(shown()).toEqual([]);
        expect(vm.take()).toEqual([{ url: A, made: null }, { url: B }]);
    });

    it("sends what is still being made as such", () => {
        make.mockReturnValue(new Promise(() => {}));
        create().setText(A);
        expect(vm.take()).toEqual([{ url: A, making: expect.any(Promise) } satisfies LinkPreviewToSend]);
    });

    it("says nothing when previews are not sent, or cannot be made here", async () => {
        create().setText("No link");
        expect(vm.take()).toBeUndefined();

        vi.mocked(devicePreviews).mockReturnValue(undefined);
        create().setText(A);
        expect(vm.take()).toBeUndefined();

        vi.mocked(devicePreviews).mockReturnValue(make);
        const getValue = vi.spyOn(SettingsStore, "getValue");
        for (const off of ["sendLinkPreviews", "urlPreviewsEnabled"]) {
            getValue.mockImplementation((name) => name !== off);
            create().setText(A);
            expect(vm.take()).toBeUndefined();
        }
        // They can be turned off for one conversation.
        expect(getValue).toHaveBeenCalledWith("urlPreviewsEnabled", "!a:b");
        expect(make).not.toHaveBeenCalled();
    });

    describe("while editing", () => {
        it("does not get a picture that was sent openly in an encrypted message, but sends it again", () => {
            const open = { "matrix:matched_url": A, "og:title": "Before", "og:image": "mxc://a/b" };
            const content = { "msgtype": "m.text", "body": A, "m.url_previews": [open] };
            create(content);
            expect(vm.getSnapshot().items[0].picture?.src).toBeTruthy();
            vi.spyOn(MatrixEvent.prototype, "isEncrypted").mockReturnValue(true);
            create(content);
            expect(vm.getSnapshot().items[0]).toMatchObject({ title: "Before", picture: undefined });
            expect(vm.take()![0].sent!.stable).toEqual(open);
        });

        const entry = { "matrix:matched_url": A, "og:title": "Before" };
        const sent = { "msgtype": "m.text", "body": `See ${A} and ${B}`, "m.url_previews": [entry] };

        it("shows what was sent, and makes nothing new until there is a new link", async () => {
            create(sent);
            await vi.advanceTimersByTimeAsync(1000);
            expect(shown()).toEqual(["Before"]);
            expect(make).not.toHaveBeenCalled();
            // The other link had none on purpose.
            expect(vm.take()).toEqual([{ url: A, sent: expect.objectContaining({ stable: entry }) }]);

            const added = "https://example.org/new";
            vm.setText(`${sent.body} ${added}`);
            await settle();
            expect(make).toHaveBeenCalledExactlyOnceWith(added);
            expect(vm.take()).toHaveLength(2);
        });

        it("says so when its links are gone, or their previews are", () => {
            create(sent).setText("Nothing");
            expect(vm.take()).toEqual([]);
            create(sent).remove(A);
            expect(vm.take()).toEqual([]);
        });

        it("says nothing when the message did not", () => {
            create({ msgtype: "m.text", body: A });
            expect(vm.take()).toBeUndefined();
        });
    });
});
