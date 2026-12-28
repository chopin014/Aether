// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import ContentMessages from "../../ContentMessages";
import { Action } from "../../dispatcher/actions";
import dis from "../../dispatcher/dispatcher";
import { RoomUpload } from "../../models/RoomUpload";
import { UploadListViewModel } from "./UploadListViewModel";

const ROOM = "!room:server";

describe("UploadListViewModel", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    function setup(...uploads: RoomUpload[]) {
        const messages = ContentMessages.sharedInstance();
        const shown = vi.spyOn(messages, "getShownUploads").mockReturnValue(uploads);
        const vm = new UploadListViewModel({ client: {} as MatrixClient, roomId: ROOM });
        return { messages, shown, vm };
    }

    it("shows files on their way and how far they are", () => {
        const upload = new RoomUpload(ROOM, "a.pdf", undefined, 100, false, "application/pdf");
        const share = new RoomUpload(ROOM, "Modpack", undefined, 900, true, undefined, true);
        const { vm } = setup(upload, share);
        expect(vm.getSnapshot().uploads).toEqual([
            {
                id: upload.id,
                name: "a.pdf",
                mimetype: "application/pdf",
                folder: false,
                state: { kind: "uploading", size: 100, done: 0 },
            },
            {
                id: share.id,
                name: "Modpack",
                mimetype: undefined,
                folder: true,
                state: { kind: "preparing", size: 900, done: 0 },
            },
        ]);

        upload.onProgress({ loaded: 60, total: 110 });
        dis.dispatch({ action: Action.UploadProgress, upload }, true);
        expect(vm.getSnapshot().uploads[0].state).toEqual({ kind: "uploading", size: 110, done: 60 });
        vm.dispose();
    });

    it("leaves other rooms' uploads alone", () => {
        const { vm, shown } = setup();
        shown.mockClear();
        dis.dispatch({ action: Action.UploadProgress, upload: new RoomUpload("!other:server", "b") }, true);
        dis.dispatch({ action: Action.UploadStarted, upload: new RoomUpload(ROOM, "b") }, true);
        expect(shown).toHaveBeenCalledTimes(1);

        vm.dispose();
        dis.dispatch({ action: Action.UploadStarted, upload: new RoomUpload(ROOM, "b") }, true);
        expect(shown).toHaveBeenCalledTimes(1);
    });

    it("stops, sends again and gives up", () => {
        const upload = new RoomUpload(ROOM, "a.pdf", undefined, 100);
        const { vm, messages } = setup(upload);
        const cancel = vi.spyOn(messages, "cancelUpload").mockReturnValue(undefined);
        const retry = vi.spyOn(messages, "retryUpload").mockReturnValue(undefined);
        const dismiss = vi.spyOn(messages, "dismissUpload").mockReturnValue(true);

        vm.cancel(upload.id);
        expect(cancel).toHaveBeenCalledWith(upload);

        upload.failure = "offline";
        upload.retry = vi.fn();
        dis.dispatch({ action: Action.UploadFailed, upload, error: null }, true);
        expect(vm.getSnapshot().uploads[0].state).toEqual({ kind: "failed", reason: "offline", canRetry: true });
        vm.retry(upload.id);
        vm.dismiss(upload.id);
        expect(retry).toHaveBeenCalledWith(upload);
        expect(dismiss).toHaveBeenCalledWith(upload);

        vm.cancel(-1);
        expect(cancel).toHaveBeenCalledTimes(1);
        vm.dispose();
    });
});
