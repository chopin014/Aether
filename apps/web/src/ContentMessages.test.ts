/*
Copyright 2026 Element Creations Ltd.
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import "vitest-canvas-mock";
import {
    ConnectionError,
    type ISendEventResponse,
    type MatrixClient,
    MatrixError,
    RelationType,
    type UploadResponse,
} from "matrix-js-sdk/src/matrix";
import { type ImageInfo } from "matrix-js-sdk/src/types";
import encrypt, { type IEncryptedFile } from "matrix-encrypt-attachment";
import { createTestClient, flushPromises, mkEvent } from "test-utils";

import ContentMessages, { UploadCanceledError, uploadFile, withEnforcedUploadLimit } from "./ContentMessages";
import { clearUploadedMediaCache, queryUploadedMediaCache } from "./utils/UploadedMediaCache";
import { doMaybeLocalRoomAction } from "./utils/local-room";
import { BlurhashEncoder } from "./BlurhashEncoder";
import Modal from "./Modal";
import ErrorDialog from "./components/views/dialogs/ErrorDialog";
import UploadConfirmDialog from "./components/views/dialogs/UploadConfirmDialog";
import UploadFailureDialog from "./components/views/dialogs/UploadFailureDialog";
import dis from "./dispatcher/dispatcher";
import { Action } from "./dispatcher/actions";
import { MatrixClientPeg } from "./MatrixClientPeg";
import { _t } from "./languageHandler";
import { PosthogAnalytics } from "./PosthogAnalytics";
import { askDirectShareConsent, confirmDirectShareSend } from "./components/views/direct-share/DirectShareDialog";

vi.mock("matrix-encrypt-attachment", () => ({ default: { encryptAttachment: vi.fn().mockResolvedValue({}) } }));

vi.mock("./BlurhashEncoder", () => ({
    BlurhashEncoder: {
        instance: {
            getBlurhash: vi.fn(),
        },
    },
}));

vi.mock("./utils/local-room", () => ({
    doMaybeLocalRoomAction: vi.fn(),
}));

const directShare = vi.hoisted(() => ({
    supported: false,
    classify: vi.fn(),
    addFiles: vi.fn(),
    share: vi.fn(),
    discard: vi.fn(),
}));
vi.mock("./direct-share/DirectShareManager", () => ({
    DirectShareManager: {
        get isSupported() {
            return directShare.supported;
        },
        instance: directShare,
    },
}));
vi.mock("./components/views/direct-share/DirectShareDialog", () => ({
    askDirectShareConsent: vi.fn(),
    confirmDirectShareSend: vi.fn(),
}));

const createElement = document.createElement.bind(document);

vi.stubGlobal("OffscreenCanvas", undefined);

describe("ContentMessages", () => {
    const stickerUrl = "https://example.com/sticker";
    const roomId = "!room:example.com";
    const imageInfo = {} as unknown as ImageInfo;
    const text = "test sticker";
    let client: MatrixClient;
    let contentMessages: ContentMessages;
    let prom: Promise<ISendEventResponse>;

    beforeEach(() => {
        client = createTestClient();
        contentMessages = new ContentMessages();
        prom = Promise.resolve<ISendEventResponse>({ event_id: "$event_id" });
    });

    describe("sendStickerContentToRoom", () => {
        beforeEach(() => {
            vi.mocked(client.sendStickerMessage).mockReturnValue(prom);
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T>(roomId: string, fn: (actualRoomId: string) => Promise<T>, client?: MatrixClient) => {
                    return fn(roomId);
                },
            );
        });

        it("should forward the call to doMaybeLocalRoomAction", async () => {
            await contentMessages.sendStickerContentToRoom(stickerUrl, roomId, null, imageInfo, text, client);
            expect(client.sendStickerMessage).toHaveBeenCalledWith(roomId, null, stickerUrl, imageInfo, text);
        });
    });

    describe("sendContentToRoom", () => {
        const roomId = "!roomId:server";
        beforeEach(() => {
            Object.defineProperty(global.Image.prototype, "src", {
                // Define the property setter
                configurable: true,
                set(src) {
                    window.setTimeout(() => this.onload());
                },
            });
            Object.defineProperty(global.Image.prototype, "height", {
                configurable: true,
                get() {
                    return 600;
                },
            });
            Object.defineProperty(global.Image.prototype, "width", {
                configurable: true,
                get() {
                    return 800;
                },
            });
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T>(roomId: string, fn: (actualRoomId: string) => Promise<T>) => fn(roomId),
            );
            vi.mocked(BlurhashEncoder.instance.getBlurhash).mockResolvedValue("blurhashstring");
        });

        it("should use m.image for image files", async () => {
            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "fileName", { type: "image/jpeg" });
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    url: "mxc://server/file",
                    msgtype: "m.image",
                }),
            );
        });

        it("should use m.image for PNG files which cannot be parsed but successfully thumbnail", async () => {
            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "fileName", { type: "image/png" });
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    url: "mxc://server/file",
                    msgtype: "m.image",
                }),
            );
        });

        it("should fall back to m.file for invalid image files", async () => {
            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "fileName", { type: "image/jpeg" });
            vi.mocked(BlurhashEncoder.instance.getBlurhash).mockRejectedValue("NOT_AN_IMAGE");
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    url: "mxc://server/file",
                    msgtype: "m.file",
                }),
            );
        });

        it("should use m.video for video files", async () => {
            vi.spyOn(document, "createElement").mockImplementation((tagName) => {
                const element = createElement(tagName);
                if (tagName === "video") {
                    (<HTMLVideoElement>element).load = vi.fn();
                    (<HTMLVideoElement>element).play = () => element.onloadeddata!(new Event("loadeddata"));
                    (<HTMLVideoElement>element).pause = vi.fn();
                    Object.defineProperty(element, "videoHeight", {
                        get() {
                            return 600;
                        },
                    });
                    Object.defineProperty(element, "videoWidth", {
                        get() {
                            return 800;
                        },
                    });
                    Object.defineProperty(element, "duration", {
                        get() {
                            return 123;
                        },
                    });
                }
                return element;
            });

            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "fileName", { type: "video/mp4" });
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    url: "mxc://server/file",
                    msgtype: "m.video",
                    info: expect.objectContaining({
                        duration: 123000,
                    }),
                }),
            );
        });

        it("should use m.audio for audio files", async () => {
            vi.spyOn(document, "createElement").mockImplementation((tagName) => {
                const element = createElement(tagName);
                if (tagName === "audio") {
                    Object.defineProperty(element, "duration", {
                        get() {
                            return 621;
                        },
                    });
                    Object.defineProperty(element, "src", {
                        set() {
                            element.onloadedmetadata!(new Event("loadedmetadata"));
                        },
                    });
                }
                return element;
            });

            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "fileName", { type: "audio/mp3" });
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    url: "mxc://server/file",
                    msgtype: "m.audio",
                    info: expect.objectContaining({
                        duration: 621000,
                    }),
                }),
            );
        });

        it("should fall back to m.file for invalid audio files", async () => {
            vi.spyOn(document, "createElement").mockImplementation((tagName) => {
                const element = createElement(tagName);
                if (tagName === "audio") {
                    Object.defineProperty(element, "src", {
                        set() {
                            element.onerror!("fail");
                        },
                    });
                }
                return element;
            });
            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "fileName", { type: "audio/mp3" });
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    url: "mxc://server/file",
                    msgtype: "m.file",
                }),
            );
        });

        it("should default to name 'Attachment' if file doesn't have a name", async () => {
            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "", { type: "text/plain" });
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    url: "mxc://server/file",
                    msgtype: "m.file",
                    body: "Attachment",
                }),
            );
        });

        it("should keep RoomUpload's total and loaded values up to date", async () => {
            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "", { type: "text/plain" });
            const prom = contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            const [upload] = contentMessages.getCurrentUploads();

            expect(upload.loaded).toBe(0);
            expect(upload.total).toBe(file.size);
            await flushPromises();
            const { progressHandler } = vi.mocked(client.uploadContent).mock.calls[0][1]!;
            progressHandler!({ loaded: 123, total: 1234 });
            expect(upload.loaded).toBe(123);
            expect(upload.total).toBe(1234);
            await prom;
        });

        it("properly handles replies", async () => {
            vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
            const file = new File([], "fileName", { type: "image/jpeg" });
            const replyToEvent = mkEvent({
                type: "m.room.message",
                user: "@bob:test",
                room: roomId,
                content: {},
                event: true,
            });
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, replyToEvent);
            expect(client.sendMessage).toHaveBeenCalledWith(
                roomId,
                null,
                expect.objectContaining({
                    "url": "mxc://server/file",
                    "msgtype": "m.image",
                    "m.mentions": {
                        user_ids: ["@bob:test"],
                    },
                }),
            );
        });

        it("handles 413 error", async () => {
            vi.mocked(client.uploadContent).mockRejectedValue(
                new MatrixError(
                    {
                        errcode: "M_TOO_LARGE",
                        error: "File size limit exceeded",
                    },
                    413,
                ),
            );
            const file = new File([], "fileName", { type: "image/jpeg" });
            const dialogSpy = vi.spyOn(Modal, "createDialog");
            await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
            expect(dialogSpy).toHaveBeenCalledWith(
                ErrorDialog,
                expect.objectContaining({
                    description: _t("upload_failed_size", { fileName: "fileName" }),
                }),
            );
            const [upload] = contentMessages.getShownUploads(client, roomId);
            expect(upload.failure).toBe("too-big");
            // It would only be refused again.
            expect(upload.retry).toBeUndefined();
            dialogSpy.mockRestore();
        });

        describe("when a file is not sent", () => {
            const file = new File(["a"], "notes.txt", { type: "text/plain" });
            const thread = { rel_type: "m.thread", event_id: "$root" };
            let dialogs: ReturnType<typeof vi.spyOn>;

            beforeEach(() => {
                dialogs = vi.spyOn(Modal, "createDialog").mockReturnValue({} as never);
                vi.mocked(client.uploadContent).mockRejectedValue(new ConnectionError("reset"));
            });

            afterEach(() => {
                dialogs.mockRestore();
            });

            it("keeps it where it would be, and sends it again", async () => {
                const stop = contentMessages.watchUploads(roomId);
                await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);

                // It shows in the room, so nothing covers it.
                expect(dialogs).not.toHaveBeenCalled();
                const [upload] = contentMessages.getShownUploads(client, roomId);
                expect(upload).toMatchObject({ failure: "connection", fileName: "notes.txt", mimetype: "text/plain" });
                expect(contentMessages.getCurrentUploads()).toHaveLength(0);
                expect(contentMessages.getShownUploads(client, "!other:server")).toHaveLength(0);
                expect(contentMessages.getShownUploads(client, roomId, thread)).toHaveLength(0);
                // Someone else who signed in since has nothing to do with it.
                expect(contentMessages.getShownUploads({} as MatrixClient, roomId)).toHaveLength(0);

                vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
                contentMessages.retryUpload(upload);
                await vi.waitFor(() => expect(client.sendMessage).toHaveBeenCalledTimes(1));
                await vi.waitFor(() => expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(0));
                stop();
            });

            it.each([
                ["there is no internet", new Error("no"), false, "offline"],
                ["the connection drops halfway", new DOMException("", "AbortError"), true, "connection"],
                ["the server has a problem", new MatrixError({ errcode: "M_UNKNOWN" }, 500), true, "other"],
            ])("knows when %s", async (_, error, online, failure) => {
                vi.mocked(client.uploadContent).mockRejectedValue(error);
                const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
                await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
                onLine.mockRestore();
                expect(contentMessages.getShownUploads(client, roomId)[0].failure).toBe(failure);
            });

            it("says so in a dialog when its room is not on screen, and can be given up on", async () => {
                const stop = contentMessages.watchUploads(roomId);
                await contentMessages.sendContentToRoom(file, roomId, thread, client, undefined);
                stop();
                expect(dialogs).toHaveBeenCalledTimes(1);

                contentMessages.dismissUpload(contentMessages.getShownUploads(client, roomId, thread)[0]);
                expect(contentMessages.getShownUploads(client, roomId, thread)).toHaveLength(0);
            });

            it("leaves it to the timeline once the message is there", async () => {
                vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
                vi.mocked(client.sendMessage).mockImplementation(async () => {
                    expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(0);
                    // Leaving now would still lose it.
                    expect(contentMessages.getCurrentUploads()).toHaveLength(1);
                    throw new ConnectionError("reset");
                });
                await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
                expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(0);
                expect(dialogs).not.toHaveBeenCalled();
            });

            it("says so when the room was forgotten meanwhile, where there is no message to leave it to", async () => {
                vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
                vi.mocked(client.getRoom).mockReturnValue(null);
                vi.mocked(client.sendMessage).mockRejectedValue(new MatrixError({ errcode: "M_FORBIDDEN" }, 403));
                await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
                expect(dialogs).toHaveBeenCalledTimes(1);
                expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(1);
            });

            it("lets go of everything on signing out, also of what fails after that", async () => {
                await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
                const upload = Promise.withResolvers<UploadResponse>();
                vi.mocked(client.uploadContent).mockReturnValue(upload.promise);
                const sending = contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
                await flushPromises();
                expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(2);
                dialogs.mockClear();

                dis.dispatch({ action: Action.OnLoggedOut }, true);
                upload.reject(new DOMException("", "AbortError"));
                await sending;
                expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(0);
                expect(dialogs).not.toHaveBeenCalled();
            });

            it("lets go of what only the client of an ended session could send", async () => {
                await contentMessages.sendContentToRoom(file, roomId, undefined, client, undefined);
                const peg = vi.spyOn(MatrixClientPeg, "get").mockReturnValue(client);
                dis.dispatch({ action: Action.ClientStarted }, true);
                expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(1);
                peg.mockReturnValue(createTestClient());
                dis.dispatch({ action: Action.ClientStarted }, true);
                expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(0);
                peg.mockRestore();
            });
        });
    });

    describe("getCurrentUploads", () => {
        const file1 = new File([], "file1");
        const file2 = new File([], "file2");
        const roomId = "!roomId:server";

        beforeEach(() => {
            vi.mocked(doMaybeLocalRoomAction).mockImplementation(
                <T>(roomId: string, fn: (actualRoomId: string) => Promise<T>) => fn(roomId),
            );
        });

        it("should return only uploads for the given relation", async () => {
            const relation = {
                rel_type: RelationType.Thread,
                event_id: "!threadId:server",
            };
            const p1 = contentMessages.sendContentToRoom(file1, roomId, relation, client, undefined);
            const p2 = contentMessages.sendContentToRoom(file2, roomId, undefined, client, undefined);

            const uploads = contentMessages.getCurrentUploads(relation);
            expect(uploads).toHaveLength(1);
            expect(uploads[0].relation).toEqual(relation);
            expect(uploads[0].fileName).toEqual("file1");
            await Promise.all([p1, p2]);
        });

        it("should return only uploads for no relation when not passed one", async () => {
            const relation = {
                rel_type: RelationType.Thread,
                event_id: "!threadId:server",
            };
            const p1 = contentMessages.sendContentToRoom(file1, roomId, relation, client, undefined);
            const p2 = contentMessages.sendContentToRoom(file2, roomId, undefined, client, undefined);

            const uploads = contentMessages.getCurrentUploads();
            expect(uploads).toHaveLength(1);
            expect(uploads[0].relation).toEqual(undefined);
            expect(uploads[0].fileName).toEqual("file2");
            await Promise.all([p1, p2]);
        });
    });

    describe("cancelUpload", () => {
        it("should cancel in-flight upload", async () => {
            const deferred = Promise.withResolvers<UploadResponse>();
            vi.mocked(client.uploadContent).mockReturnValue(deferred.promise);
            const file1 = new File([], "file1");
            const prom = contentMessages.sendContentToRoom(file1, roomId, undefined, client, undefined);
            await flushPromises();
            const { abortController } = vi.mocked(client.uploadContent).mock.calls[0][1]!;
            expect(abortController!.signal.aborted).toBeFalsy();
            const [upload] = contentMessages.getCurrentUploads();
            contentMessages.cancelUpload(upload);
            expect(abortController!.signal.aborted).toBeTruthy();
            deferred.resolve({} as UploadResponse);
            await prom;
        });
    });
});

describe("uploadFile", () => {
    let client: MatrixClient;

    beforeEach(() => {
        vi.clearAllMocks();
        client = createTestClient();
    });

    it("should not encrypt the file if the room isn't encrypted", async () => {
        vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
        const progressHandler = vi.fn();
        const file = new Blob([]);

        const res = await uploadFile(client, "!roomId:server", file, progressHandler);

        expect(res.url).toBe("mxc://server/file");
        expect(res.file).toBeFalsy();
        expect(encrypt.encryptAttachment).not.toHaveBeenCalled();
        expect(client.uploadContent).toHaveBeenCalledWith(file, expect.objectContaining({ progressHandler }));
    });

    it("should encrypt the file if the room is encrypted", async () => {
        vi.spyOn(client.getCrypto()!, "isEncryptionEnabledInRoom").mockResolvedValue(true);
        vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/file" });
        vi.mocked(encrypt.encryptAttachment).mockResolvedValue({
            data: new ArrayBuffer(123),
            info: {} as IEncryptedFile,
        });
        const progressHandler = vi.fn();
        const file = new Blob(["123"]);

        const res = await uploadFile(client, "!roomId:server", file, progressHandler);

        expect(res.url).toBeFalsy();
        expect(res.file).toEqual(
            expect.objectContaining({
                url: "mxc://server/file",
            }),
        );
        expect(encrypt.encryptAttachment).toHaveBeenCalled();
        expect(client.uploadContent).toHaveBeenCalledWith(
            expect.any(Blob),
            expect.objectContaining({
                progressHandler,
                includeFilename: false,
                type: "application/octet-stream",
            }),
        );
        expect(vi.mocked(client.uploadContent).mock.calls[0][0]).not.toBe(file);
    });

    it("should keep the uploaded file so it does not have to be downloaded again", async () => {
        clearUploadedMediaCache();
        vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/plain" });
        const file = new Blob(["hello"]);

        await uploadFile(client, "!roomId:server", file);

        expect(queryUploadedMediaCache("mxc://server/plain")).toBe(file);
    });

    it("should keep the plaintext of an encrypted upload rather than the ciphertext", async () => {
        clearUploadedMediaCache();
        vi.spyOn(client.getCrypto()!, "isEncryptionEnabledInRoom").mockResolvedValue(true);
        vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://server/encrypted" });
        vi.mocked(encrypt.encryptAttachment).mockResolvedValue({
            data: new ArrayBuffer(123),
            info: {} as IEncryptedFile,
        });
        const file = new Blob(["hello"]);

        await uploadFile(client, "!roomId:server", file);

        expect(queryUploadedMediaCache("mxc://server/encrypted")).toBe(file);
    });

    it("should throw UploadCanceledError upon aborting the upload", async () => {
        vi.mocked(client.uploadContent).mockResolvedValue({ content_uri: "mxc://foo/bar" });
        const file = new Blob([]);
        const controller = new AbortController();
        controller.abort();

        await expect(uploadFile(client, "!roomId:server", file, undefined, controller)).rejects.toThrow(
            UploadCanceledError,
        );
    });
});

describe("sendContentListToRoom analytics", () => {
    const roomId = "!roomId:server";
    let client: MatrixClient;
    let contentMessages: ContentMessages;
    let trackEvent: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        client = createTestClient();
        vi.mocked(client.getMediaConfig).mockResolvedValue({});
        vi.mocked(doMaybeLocalRoomAction).mockImplementation(
            <T>(roomId: string, fn: (actualRoomId: string) => Promise<T>) => fn(roomId),
        );
        contentMessages = new ContentMessages();
        vi.spyOn(contentMessages, "sendContentToRoom").mockResolvedValue(undefined);
        trackEvent = vi.spyOn(PosthogAnalytics.instance, "trackEvent").mockImplementation(() => {});
        // Automatically continue through the per-file confirmation dialog.
        vi.spyOn(Modal, "createDialog").mockImplementation((component: unknown, ...rest: any[]) => {
            if (component === UploadConfirmDialog) {
                return { finished: Promise.resolve([true, false]) } as any;
            }
            // Any other dialog (e.g. the fetching-media-config spinner) never resolves on its own.
            return { finished: new Promise(() => {}), close: vi.fn() } as any;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function mkFile(type: string, name = "file"): File {
        return new File(["content"], name, { type });
    }

    it("tracks AttachmentSend with the most common file type when files are sent", async () => {
        const files = [mkFile("image/png", "a.png"), mkFile("image/jpeg", "b.jpg"), mkFile("video/mp4", "c.mp4")];
        await contentMessages.sendContentListToRoom(files, roomId, undefined, undefined, client);

        expect(trackEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                eventName: "AttachmentSend",
                count: 3,
                kind: "local",
                type: "image",
            }),
        );
    });

    it("marks the attachment as a reply and in-thread when applicable", async () => {
        const replyToEvent = { getId: () => "$event" } as any;
        const relation = { rel_type: "m.thread" } as any;
        await contentMessages.sendContentListToRoom([mkFile("text/plain")], roomId, relation, replyToEvent, client);

        expect(trackEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                eventName: "AttachmentSend",
                isReply: true,
                inThread: true,
            }),
        );
    });

    it("tracks AttachmentCancel when the user cancels at the confirmation dialog", async () => {
        vi.spyOn(Modal, "createDialog").mockImplementation((component: unknown) => {
            if (component === UploadConfirmDialog) {
                return { finished: Promise.resolve([false, false]) } as any;
            }
            return { finished: new Promise(() => {}), close: vi.fn() } as any;
        });

        await contentMessages.sendContentListToRoom([mkFile("text/plain")], roomId, undefined, undefined, client);

        expect(trackEvent).toHaveBeenCalledWith(
            expect.objectContaining({
                eventName: "AttachmentCancel",
                kind: "local",
                stage: "Confirmation",
            }),
        );
        expect(contentMessages.sendContentToRoom).not.toHaveBeenCalled();
    });
});

describe("withEnforcedUploadLimit", () => {
    it("applies matrix.org's enforced limit over the 1 GiB it reports", () => {
        expect(withEnforcedUploadLimit({ "m.upload.size": 1073741824 }, "matrix.org")).toEqual({
            "m.upload.size": 10_000_000,
        });
        expect(withEnforcedUploadLimit({}, "matrix.org")).toEqual({ "m.upload.size": 10_000_000 });
    });

    it("keeps a lower reported limit, and other servers' limits", () => {
        expect(withEnforcedUploadLimit({ "m.upload.size": 5_000_000 }, "matrix.org")).toEqual({
            "m.upload.size": 5_000_000,
        });
        expect(withEnforcedUploadLimit({ "m.upload.size": 1073741824 }, "example.org")).toEqual({
            "m.upload.size": 1073741824,
        });
        expect(withEnforcedUploadLimit({}, null)).toEqual({});
    });
});

describe("sendContentListToRoom upload limit", () => {
    const roomId = "!roomId:server";

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("tells the person a file is too large for matrix.org before sending it", async () => {
        const client = createTestClient();
        vi.mocked(client.getDomain).mockReturnValue("matrix.org");
        vi.mocked(client.getMediaConfig).mockResolvedValue({ "m.upload.size": 1073741824 });
        const contentMessages = new ContentMessages();
        vi.spyOn(contentMessages, "sendContentToRoom").mockResolvedValue(undefined);
        const createDialog = vi.spyOn(Modal, "createDialog").mockImplementation((component: unknown) => {
            if (component === UploadFailureDialog) return { finished: Promise.resolve([false]) } as any;
            if (component === UploadConfirmDialog) return { finished: Promise.resolve([true, false]) } as any;
            return { finished: new Promise(() => {}), close: vi.fn() } as any;
        });
        const file = new File(["zip"], "early_xmas.zip", { type: "application/zip" });
        Object.defineProperty(file, "size", { value: 10_000_001 });

        await contentMessages.sendContentListToRoom([file], roomId, undefined, undefined, client);

        expect(createDialog).toHaveBeenCalledWith(
            UploadFailureDialog,
            expect.objectContaining({ badFiles: [file], uploadLimit: 10_000_000 }),
        );
        expect(contentMessages.sendContentToRoom).not.toHaveBeenCalled();
        expect(contentMessages.getUploadLimit()).toBe(10_000_000);
    });

    it("does not check files against the previous account's limit when its fetch finishes late", async () => {
        type MediaConfig = Awaited<ReturnType<MatrixClient["getMediaConfig"]>>;
        let resolveOld!: (config: MediaConfig) => void;
        const oldFetch = {
            promise: new Promise<MediaConfig>((resolve) => (resolveOld = resolve)),
            resolve: (config: MediaConfig) => resolveOld(config),
        };
        const matrixOrg = createTestClient();
        vi.mocked(matrixOrg.getUserId).mockReturnValue("@alice:matrix.org");
        vi.mocked(matrixOrg.getHomeserverUrl).mockReturnValue("https://matrix-client.matrix.org");
        vi.mocked(matrixOrg.getDomain).mockReturnValue("matrix.org");
        vi.mocked(matrixOrg.getMediaConfig).mockReturnValue(oldFetch.promise);
        const other = createTestClient();
        vi.mocked(other.getUserId).mockReturnValue("@alice:example.org");
        vi.mocked(other.getHomeserverUrl).mockReturnValue("https://matrix.example.org");
        vi.mocked(other.getDomain).mockReturnValue("example.org");
        vi.mocked(other.getMediaConfig).mockReturnValue(new Promise(() => {}));

        const contentMessages = new ContentMessages();
        vi.spyOn(contentMessages, "sendContentToRoom").mockResolvedValue(undefined);
        let spinners = 0;
        let dismissSecond!: () => void;
        const createDialog = vi.spyOn(Modal, "createDialog").mockImplementation((component: unknown) => {
            if (component === UploadFailureDialog) return { finished: Promise.resolve([false]) } as any;
            if (component === UploadConfirmDialog) return { finished: Promise.resolve([true, false]) } as any;
            // The person dismisses both spinners, the second one after the first account's limit arrived.
            const finished =
                spinners++ === 0 ? Promise.resolve([]) : new Promise<unknown[]>((r) => (dismissSecond = () => r([])));
            return { finished, close: vi.fn() } as any;
        });
        const file = new File(["zip"], "early_xmas.zip", { type: "application/zip" });
        Object.defineProperty(file, "size", { value: 20_000_000 });

        await contentMessages.sendContentListToRoom([file], roomId, undefined, undefined, matrixOrg);
        const sending = contentMessages.sendContentListToRoom([file], roomId, undefined, undefined, other);
        oldFetch.resolve({ "m.upload.size": 1073741824 });
        await flushPromises();
        dismissSecond();
        await sending;

        // The other account's limit never arrived, so nothing is checked against matrix.org's and nothing is sent.
        expect(createDialog).not.toHaveBeenCalledWith(UploadFailureDialog, expect.anything());
        expect(contentMessages.sendContentToRoom).not.toHaveBeenCalled();
    });

    it("fetches the limit again after signing in to another homeserver", async () => {
        const matrixOrg = createTestClient();
        vi.mocked(matrixOrg.getUserId).mockReturnValue("@alice:matrix.org");
        vi.mocked(matrixOrg.getHomeserverUrl).mockReturnValue("https://matrix-client.matrix.org");
        vi.mocked(matrixOrg.getDomain).mockReturnValue("matrix.org");
        vi.mocked(matrixOrg.getMediaConfig).mockResolvedValue({ "m.upload.size": 1073741824 });
        const other = createTestClient();
        vi.mocked(other.getUserId).mockReturnValue("@alice:example.org");
        vi.mocked(other.getHomeserverUrl).mockReturnValue("https://matrix.example.org");
        vi.mocked(other.getDomain).mockReturnValue("example.org");
        vi.mocked(other.getMediaConfig).mockResolvedValue({ "m.upload.size": 50_000_000 });

        const contentMessages = new ContentMessages();
        vi.spyOn(contentMessages, "sendContentToRoom").mockResolvedValue(undefined);
        const createDialog = vi.spyOn(Modal, "createDialog").mockImplementation((component: unknown) => {
            if (component === UploadFailureDialog) return { finished: Promise.resolve([false]) } as any;
            if (component === UploadConfirmDialog) return { finished: Promise.resolve([true, false]) } as any;
            return { finished: new Promise(() => {}), close: vi.fn() } as any;
        });
        const file = new File(["zip"], "early_xmas.zip", { type: "application/zip" });
        Object.defineProperty(file, "size", { value: 20_000_000 });

        await contentMessages.sendContentListToRoom([file], roomId, undefined, undefined, matrixOrg);
        expect(contentMessages.sendContentToRoom).not.toHaveBeenCalled();

        createDialog.mockClear();
        await contentMessages.sendContentListToRoom([file], roomId, undefined, undefined, other);
        expect(other.getMediaConfig).toHaveBeenCalled();
        expect(contentMessages.getUploadLimit()).toBe(50_000_000);
        expect(createDialog).not.toHaveBeenCalledWith(UploadFailureDialog, expect.anything());
        const [sentFile, , , sentWith] = vi.mocked(contentMessages.sendContentToRoom).mock.calls[0];
        expect(sentFile).toBe(file);
        expect(sentWith).toBe(other);
    });
});

describe("sending files directly", () => {
    const roomId = "!roomId:server";
    const GB = 1024 * 1024 * 1024;
    let client: MatrixClient;
    let contentMessages: ContentMessages;
    let createDialog: ReturnType<typeof vi.spyOn>;

    const bundle = (name: string, kind: "file" | "folder", size: number) => ({
        id: `id-${name}`,
        role: "share" as const,
        name,
        kind,
        size,
        files: [],
        location: `/home/me/${name}`,
        complete: true,
        state: null,
    });

    function mkFile(name: string, size: number, type = ""): File {
        const file = new File(["x"], name, { type });
        Object.defineProperty(file, "size", { value: size });
        return file;
    }

    beforeEach(() => {
        directShare.supported = true;
        client = createTestClient();
        vi.mocked(client.getMediaConfig).mockResolvedValue({ "m.upload.size": 10_000_000 });
        vi.mocked(client.sendMessage).mockResolvedValue({ event_id: "$caption" });
        vi.mocked(doMaybeLocalRoomAction).mockImplementation(
            <T>(roomId: string, fn: (actualRoomId: string) => Promise<T>) => fn(roomId),
        );
        contentMessages = new ContentMessages();
        vi.spyOn(contentMessages, "sendContentToRoom").mockResolvedValue(undefined);
        vi.spyOn(PosthogAnalytics.instance, "trackEvent").mockImplementation(() => {});
        createDialog = vi.spyOn(Modal, "createDialog").mockImplementation((component: unknown) => {
            if (component === UploadConfirmDialog) return { finished: Promise.resolve([true, true]) } as any;
            return { finished: new Promise(() => {}), close: vi.fn() } as any;
        });
        directShare.share.mockImplementation(async (_bundle, _room, _thread, decorate, onProgress) => {
            const content = { msgtype: "io.aether.direct_share", body: "" };
            decorate(content);
            onProgress(1, 1);
            return "$share";
        });
        vi.mocked(askDirectShareConsent).mockResolvedValue(true);
        vi.mocked(confirmDirectShareSend).mockResolvedValue(true);
    });

    afterEach(() => {
        directShare.supported = false;
        vi.resetAllMocks();
        vi.restoreAllMocks();
    });

    it("sends folders and files over the server's limit directly, and uploads the rest", async () => {
        const modpack = mkFile("Modpack", 4096);
        const world = mkFile("world.zip", 2 * GB, "application/zip");
        const photo = mkFile("photo.png", 1000, "image/png");
        directShare.classify.mockResolvedValue(["folder", "file", "file"]);
        directShare.addFiles.mockResolvedValue([bundle("Modpack", "folder", GB), bundle("world.zip", "file", 2 * GB)]);

        await contentMessages.sendContentListToRoom([modpack, world, photo], roomId, undefined, undefined, client);
        await flushPromises();

        expect(directShare.addFiles).toHaveBeenCalledWith([modpack, world]);
        expect(confirmDirectShareSend).toHaveBeenCalledWith(
            [
                { name: "Modpack", kind: "folder", size: GB },
                { name: "world.zip", kind: "file", size: 2 * GB },
            ],
            10_000_000,
        );
        expect(contentMessages.sendContentToRoom).toHaveBeenCalledTimes(1);
        expect(vi.mocked(contentMessages.sendContentToRoom).mock.calls[0][0]).toBe(photo);
        expect(directShare.share).toHaveBeenCalledTimes(2);
        expect(directShare.share.mock.calls[1][6]).toEqual(expect.objectContaining({ mimetype: "application/zip" }));
        expect(createDialog).not.toHaveBeenCalledWith(UploadFailureDialog, expect.anything());
    });

    it("only explains direct sharing the first time when the files were already reviewed in the tray", async () => {
        directShare.classify.mockResolvedValue(["folder"]);
        directShare.addFiles.mockResolvedValue([bundle("Modpack", "folder", GB)]);

        await contentMessages.sendContentListToRoom(
            [mkFile("Modpack", 4096)],
            roomId,
            undefined,
            undefined,
            client,
            undefined,
            {
                skipConfirmation: true,
            },
        );

        // A folder is never over the limit: it simply cannot be uploaded.
        expect(askDirectShareConsent).toHaveBeenCalledWith(
            { mode: "send", items: [{ name: "Modpack", kind: "folder", size: GB }] },
            null,
        );
        expect(confirmDirectShareSend).not.toHaveBeenCalled();
    });

    it("sends the caption on its own first, in the thread, when only direct shares go", async () => {
        directShare.classify.mockResolvedValue(["folder"]);
        directShare.addFiles.mockResolvedValue([bundle("Modpack", "folder", GB)]);
        const relation = { rel_type: RelationType.Thread, event_id: "$root" };
        // The files are checked meanwhile, but their message waits for the caption's.
        const sent: string[] = [];
        vi.mocked(client.sendMessage).mockImplementation(async () => {
            sent.push("caption");
            return { event_id: "$caption" };
        });
        directShare.share.mockImplementation(async (...args: unknown[]) => {
            await (args[6] as { before: Promise<unknown> }).before;
            sent.push("share");
            return "$share";
        });

        await contentMessages.sendContentListToRoom(
            [mkFile("Modpack", 4096)],
            roomId,
            relation,
            undefined,
            client,
            undefined,
            {
                skipConfirmation: true,
                caption: { body: "for tonight" },
            },
        );
        await flushPromises();

        expect(client.sendMessage).toHaveBeenCalledWith(
            roomId,
            "$root",
            expect.objectContaining({ msgtype: "m.text", body: "for tonight" }),
        );
        const [, , threadId, decorate] = [null, ...directShare.share.mock.calls[0].slice(1)];
        expect(threadId).toBe("$root");
        const content: Record<string, unknown> = {};
        (decorate as (content: Record<string, unknown>) => void)(content);
        expect(content["m.relates_to"]).toEqual(expect.objectContaining({ rel_type: RelationType.Thread }));
        expect(sent).toEqual(["caption", "share"]);
    });

    it("forgets the files when the person changes their mind", async () => {
        directShare.classify.mockResolvedValue(["folder"]);
        const modpack = bundle("Modpack", "folder", GB);
        directShare.addFiles.mockResolvedValue([modpack]);
        vi.mocked(confirmDirectShareSend).mockResolvedValue(false);

        await contentMessages.sendContentListToRoom([mkFile("Modpack", 4096)], roomId, undefined, undefined, client);

        expect(directShare.discard).toHaveBeenCalledWith(modpack);
        expect(directShare.share).not.toHaveBeenCalled();
    });

    it("says when files changed while being checked", async () => {
        directShare.classify.mockResolvedValue(["file"]);
        directShare.addFiles.mockResolvedValue([bundle("world.zip", "file", 2 * GB)]);
        directShare.share.mockRejectedValue(new Error("direct-share:changed"));

        await contentMessages.sendContentListToRoom(
            [mkFile("world.zip", 2 * GB)],
            roomId,
            undefined,
            undefined,
            client,
        );
        await flushPromises();

        expect(createDialog).toHaveBeenCalledWith(
            ErrorDialog,
            expect.objectContaining({
                description: _t("room|upload|direct_share_changed", { fileName: "world.zip" }),
            }),
        );
        expect(contentMessages.getCurrentUploads()).toHaveLength(0);

        // Sending it again picks the file up anew, as it is now.
        const [upload] = contentMessages.getShownUploads(client, roomId);
        expect(upload.failure).toBe("changed");
        directShare.addFiles.mockResolvedValue([bundle("world.zip", "file", 3 * GB)]);
        directShare.share.mockResolvedValue("$share");
        contentMessages.retryUpload(upload);
        await flushPromises();
        expect(directShare.share).toHaveBeenCalledTimes(2);
        expect(directShare.share.mock.calls[1][0].size).toBe(3 * GB);
        expect(contentMessages.getShownUploads(client, roomId)).toHaveLength(0);
    });

    it("says which dropped files could not be read", async () => {
        directShare.classify.mockResolvedValue(["folder"]);
        directShare.addFiles.mockResolvedValue([null]);

        await contentMessages.sendContentListToRoom([mkFile("Gone", 4096)], roomId, undefined, undefined, client);

        expect(createDialog).toHaveBeenCalledWith(
            ErrorDialog,
            expect.objectContaining({ description: _t("room|upload|direct_share_unreadable", { fileName: "Gone" }) }),
        );
        expect(directShare.share).not.toHaveBeenCalled();
    });

    it("uploads as usual when the files cannot be checked", async () => {
        directShare.classify.mockRejectedValue(new Error("no"));
        const photo = mkFile("photo.png", 1000, "image/png");

        await contentMessages.sendContentListToRoom([photo], roomId, undefined, undefined, client);

        expect(contentMessages.sendContentToRoom).toHaveBeenCalledTimes(1);
        expect(directShare.share).not.toHaveBeenCalled();
    });

    it("shares a picked folder after asking", async () => {
        const modpack = bundle("Modpack", "folder", GB);

        await contentMessages.shareDirectly(modpack, roomId, undefined, undefined, client);

        expect(confirmDirectShareSend).toHaveBeenCalledWith([{ name: "Modpack", kind: "folder", size: GB }], null);
        expect(directShare.share).toHaveBeenCalledWith(
            modpack,
            roomId,
            null,
            expect.any(Function),
            expect.any(Function),
            expect.any(Function),
            expect.objectContaining({ mimetype: undefined }),
        );
    });
});
