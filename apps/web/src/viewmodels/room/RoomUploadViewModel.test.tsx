/*
 * Copyright (c) 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

// @vitest-environment happy-dom

import React from "react";
import {
    type IEventRelation,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";
import { render } from "test-utils-rtl";
import {
    vi,
    describe,
    it,
    expect,
    beforeEach,
    afterEach,
    afterAll,
    type MockedObject,
    type MockInstance,
} from "vitest";
import { getRoomContext, mkEvent, mkStubRoom, stubClient } from "test-utils";

import { RoomUploadContextProvider, RoomUploadViewModel } from "./RoomUploadViewModel";
import { TimelineRenderingType } from "../../contexts/RoomContext";
import defaultDispatcher, { MatrixDispatcher } from "../../dispatcher/dispatcher";
import ContentMessages from "../../ContentMessages";
import { ComposerApi } from "../../modules/ComposerApi";
import type { ComposerInsertFilesPayload } from "../../dispatcher/payloads/ComposerInsertFilePayload";
import { ScopedRoomContextProvider } from "../../contexts/ScopedRoomContext";
import { Action } from "../../dispatcher/actions";
import MatrixClientContext from "../../contexts/MatrixClientContext";
import { PosthogAnalytics } from "../../PosthogAnalytics";
import SettingsStore from "../../settings/SettingsStore";
import Modal from "../../Modal";
import ImageView from "../../components/views/elements/ImageView";
import { DirectShareManager } from "../../direct-share/DirectShareManager";

const sendContentListToRoomSpy = vi.spyOn(ContentMessages.sharedInstance(), "sendContentListToRoom");

describe("RoomUploadViewModel", () => {
    let client: MockedObject<MatrixClient>;
    let room: MockedObject<Room>;
    let dis: MockedObject<MatrixDispatcher>;
    beforeEach(() => {
        vi.clearAllMocks();
        client = stubClient() as MockedObject<MatrixClient>;
        room = mkStubRoom("!room", undefined, undefined) as MockedObject<Room>;
        dis = {
            dispatch: vi.fn(),
        } as Partial<MatrixDispatcher> as MockedObject<MatrixDispatcher>;
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });

    it.each([true, false])("handles state when room.maySendMessage = %s", (maySendMessage) => {
        room.maySendMessage.mockReturnValue(maySendMessage);
        const vm = new RoomUploadViewModel(
            room,
            client,
            TimelineRenderingType.Room,
            dis,
            undefined,
            undefined,
            () => {},
        );
        expect(vm.getSnapshot().options).toHaveLength(maySendMessage ? 1 : 0);
        room.maySendMessage.mockReturnValue(!maySendMessage);
        room.emit(RoomEvent.CurrentStateUpdated, room, null as any, null as any);
        expect(vm.getSnapshot().options).toHaveLength(maySendMessage ? 0 : 1);
    });

    it("handles custom upload option", async () => {
        const compApi = new ComposerApi(new MatrixDispatcher());
        const replyEv = mkEvent({ type: "fake", content: {}, user: "any", event: true });
        const vm = new RoomUploadViewModel(
            room,
            client,
            TimelineRenderingType.Room,
            dis,
            replyEv,
            {
                rel_type: "any_type",
            },
            () => {},
            compApi,
        );
        const onSelected = vi.fn();
        const icon = { myicon: 5 } as any;
        compApi.addFileUploadOption({
            type: "org.example.test",
            label: "My uploader",
            icon,
            onSelected,
        });
        // The module option must appear exactly once, alongside the built-in local option.
        expect(vm.getSnapshot().options).toEqual([
            expect.objectContaining({ type: "local" }),
            { type: "org.example.test", label: "My uploader", icon },
        ]);
        vm.onUploadOptionSelected("org.example.test");
        expect(onSelected).toHaveBeenCalledWith(
            room.roomId,
            { view: "room" },
            {
                inReplyToEventId: replyEv.getId(),
                relType: "any_type",
            },
        );
    });

    describe("uploads via input", () => {
        it("redirected if guest", async () => {
            client.isGuest.mockReturnValue(true);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            await vm.initiateViaInputFiles([] as unknown as FileList);
            expect(dis.dispatch).toHaveBeenCalledWith({ action: "require_registration" });
        });
        it("skips empty files", async () => {
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            await vm.initiateViaInputFiles([] as unknown as FileList);
            expect(dis.dispatch).not.toHaveBeenCalled();
        });
        it("uploads with correct context", async () => {
            sendContentListToRoomSpy.mockResolvedValue(undefined);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Thread,
                dis,
                undefined,
                undefined,
                () => {},
            );
            const replyEvent = mkEvent({ event: true, type: "anything", user: "anyone", content: {} });
            vm.setReplyToEvent(replyEvent);
            const threadRelation: IEventRelation = { key: "foo" };
            vm.setThreadRelation(threadRelation);
            const fileList = [
                {
                    name: "fake.png",
                    size: 1024,
                    type: "image/png",
                },
            ] as unknown as FileList;
            await vm.initiateViaInputFiles(fileList);
            expect(sendContentListToRoomSpy).toHaveBeenCalledWith(
                fileList,
                room.roomId,
                threadRelation,
                replyEvent,
                client,
                TimelineRenderingType.Thread,
            );
        });
    });

    describe("uploads via data transfer", () => {
        it("redirected if guest", async () => {
            client.isGuest.mockReturnValue(true);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            await vm.initiateViaDataTransfer({} as DataTransfer);
            expect(dis.dispatch).toHaveBeenCalledWith({ action: "require_registration" });
        });
        it("skips empty files", async () => {
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Room,
                dis,
                undefined,
                undefined,
                () => {},
            );
            await vm.initiateViaDataTransfer({ files: [] as unknown as FileList } as DataTransfer);
            expect(dis.dispatch).not.toHaveBeenCalled();
        });
        it("uploads with correct context", async () => {
            sendContentListToRoomSpy.mockResolvedValue(undefined);
            const vm = new RoomUploadViewModel(
                room,
                client,
                TimelineRenderingType.Thread,
                dis,
                undefined,
                undefined,
                () => {},
            );
            const replyEvent = mkEvent({ event: true, type: "anything", user: "anyone", content: {} });
            vm.setReplyToEvent(replyEvent);
            const threadRelation: IEventRelation = { key: "foo" };
            vm.setThreadRelation(threadRelation);
            const files = [
                {
                    name: "fake.png",
                    size: 1024,
                    type: "image/png",
                },
            ] as unknown as FileList;
            await vm.initiateViaDataTransfer({ files } as DataTransfer);
            expect(sendContentListToRoomSpy).toHaveBeenCalledWith(
                files,
                room.roomId,
                threadRelation,
                replyEvent,
                client,
                TimelineRenderingType.Thread,
            );
        });
    });

    describe("RoomUploadContextProvider", () => {
        it("uploads when called via module API", async () => {
            sendContentListToRoomSpy.mockResolvedValue(undefined);
            render(
                <MatrixClientContext.Provider value={client}>
                    <ScopedRoomContextProvider {...getRoomContext(room, {})}>
                        <RoomUploadContextProvider>
                            <p>Any child</p>
                        </RoomUploadContextProvider>
                    </ScopedRoomContextProvider>
                </MatrixClientContext.Provider>,
            );
            const files = [
                {
                    name: "fake.png",
                    size: 1024,
                    type: "image/png",
                },
            ] as File[];
            defaultDispatcher.dispatch(
                {
                    action: Action.ComposerFileInsert,
                    files,
                    timelineRenderingType: TimelineRenderingType.Room,
                } satisfies ComposerInsertFilesPayload,
                true,
            );
            expect(sendContentListToRoomSpy).toHaveBeenCalledWith(
                files,
                room.roomId,
                undefined,
                undefined,
                client,
                TimelineRenderingType.Room,
            );
        });
    });

    describe("analytics", () => {
        let trackEvent: ReturnType<typeof vi.spyOn>;

        beforeEach(() => {
            trackEvent = vi.spyOn(PosthogAnalytics.instance, "trackEvent").mockImplementation(() => {});
        });

        afterEach(() => {
            trackEvent.mockRestore();
        });

        function createVm(
            openUploadDialog: () => void,
            replyToEvent?: MatrixEvent,
            threadRelation?: IEventRelation,
            timelineRenderingType = TimelineRenderingType.Room,
        ): RoomUploadViewModel {
            return new RoomUploadViewModel(
                room,
                client,
                timelineRenderingType,
                dis,
                replyToEvent,
                threadRelation,
                openUploadDialog,
            );
        }

        it("tracks AttachmentOpen and invokes the upload function when 'local' is selected", () => {
            const openUploadDialog = vi.fn();
            const vm = createVm(openUploadDialog);
            vm.onUploadOptionSelected("local");

            expect(trackEvent).toHaveBeenCalledWith({
                eventName: "AttachmentOpen",
                isReply: false,
                inThread: false,
                kind: "local",
            });
            expect(openUploadDialog).toHaveBeenCalled();
        });

        it("marks the attachment as a reply and in-thread when applicable", () => {
            const replyToEvent = mkEvent({ event: true, type: "anything", user: "anyone", content: {} });
            const vm = createVm(vi.fn(), replyToEvent, { rel_type: "m.thread" });

            vm.onUploadOptionSelected("local");

            expect(trackEvent).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventName: "AttachmentOpen",
                    isReply: true,
                    inThread: true,
                }),
            );
        });

        it("throws for unknown upload types and does not track anything", () => {
            const vm = createVm(vi.fn());
            expect(() => vm.onUploadOptionSelected("unknown-module-type")).toThrow();
            expect(trackEvent).not.toHaveBeenCalled();
        });

        it("throws when the timeline rendering type is not Room or Thread", () => {
            const vm = createVm(vi.fn(), undefined, undefined, TimelineRenderingType.File);
            expect(() => vm.onUploadOptionSelected("local")).toThrow("TimelineRenderingType must be Room or Thread");
            expect(trackEvent).not.toHaveBeenCalled();
        });
    });
});

describe("RoomUploadViewModel attachment tray", () => {
    let client: MockedObject<MatrixClient>;
    let room: MockedObject<Room>;
    let dis: MockedObject<MatrixDispatcher>;
    let vm: RoomUploadViewModel;
    let sendList: MockInstance<ContentMessages["sendContentListToRoom"]>;

    beforeEach(() => {
        vi.clearAllMocks();
        // The first suite restores every mock when it ends, so this one keeps its own spy.
        sendList = vi.spyOn(ContentMessages.sharedInstance(), "sendContentListToRoom").mockResolvedValue(undefined);
        vi.spyOn(SettingsStore, "getValue").mockImplementation(
            ((name: string) => name === "feature_desktop_shell") as unknown as typeof SettingsStore.getValue,
        );
        vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
        vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
        client = stubClient() as MockedObject<MatrixClient>;
        room = mkStubRoom("!tray", undefined, undefined) as MockedObject<Room>;
        dis = { dispatch: vi.fn() } as Partial<MatrixDispatcher> as MockedObject<MatrixDispatcher>;
        vm = new RoomUploadViewModel(room, client, TimelineRenderingType.Room, dis, undefined, undefined, () => {});
    });

    afterEach(() => {
        vm.dispose();
        vi.restoreAllMocks();
    });

    const image = new File(["a"], "photo.png", { type: "image/png" });
    const notes = new File(["bb"], "notes.txt", { type: "text/plain" });

    it("keeps chosen files in the tray instead of sending them", async () => {
        await vm.initiateViaInputFiles([image, notes]);

        expect(sendList).not.toHaveBeenCalled();
        expect(vm.hasPendingAttachments).toBe(true);
        expect(vm.getSnapshot().attachments).toEqual([
            expect.objectContaining({ name: "photo.png", kind: "image", previewUrl: "blob:preview", size: 1 }),
            expect.objectContaining({ name: "notes.txt", kind: "file", previewUrl: undefined, size: 2 }),
        ]);
    });

    it("is found by the composer it serves", () => {
        expect(RoomUploadViewModel.forComposer("!tray")).toBe(vm);
        expect(RoomUploadViewModel.forComposer("!tray", "$thread")).toBeUndefined();
    });

    it("takes a file out of the tray", async () => {
        await vm.initiateViaInputFiles([image, notes]);
        const [first] = vm.getSnapshot().attachments;

        vm.removeAttachment(first.id);

        expect(vm.getSnapshot().attachments.map((attachment) => attachment.name)).toEqual(["notes.txt"]);
        expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
    });

    it("opens a waiting image at full size in the lightbox", async () => {
        const createDialog = vi
            .spyOn(Modal, "createDialog")
            .mockReturnValue({} as ReturnType<typeof Modal.createDialog>);
        await vm.initiateViaInputFiles([image, notes]);
        const [photo, other] = vm.getSnapshot().attachments;

        vm.openAttachment(photo.id);
        expect(createDialog).toHaveBeenCalledWith(
            ImageView,
            { src: "blob:preview", name: "photo.png", fileSize: 1 },
            "mx_Dialog_lightbox",
            undefined,
            true,
        );

        // A file that is not an image has nothing to show.
        createDialog.mockClear();
        vm.openAttachment(other.id);
        expect(createDialog).not.toHaveBeenCalled();
    });

    it("sends the files in order without asking, with the caption, and empties the tray", async () => {
        await vm.initiateViaInputFiles([image, notes]);

        await vm.sendPendingAttachments({ body: "look" });

        expect(sendList).toHaveBeenCalledWith(
            [image, notes],
            "!tray",
            undefined,
            undefined,
            client,
            TimelineRenderingType.Room,
            { skipConfirmation: true, caption: { body: "look" } },
        );
        expect(vm.hasPendingAttachments).toBe(false);
        expect(vm.getSnapshot().attachments).toEqual([]);
    });
});

describe("RoomUploadViewModel sharing directly", () => {
    let client: MockedObject<MatrixClient>;
    let room: MockedObject<Room>;
    let vm: RoomUploadViewModel;

    beforeEach(() => {
        vi.spyOn(DirectShareManager, "isSupported", "get").mockReturnValue(true);
        vi.spyOn(SettingsStore, "getValue").mockImplementation(
            ((name: string) => name === "feature_desktop_shell") as unknown as typeof SettingsStore.getValue,
        );
        vi.spyOn(ContentMessages.sharedInstance(), "fetchUploadLimit").mockResolvedValue(10_000_000);
        client = stubClient() as MockedObject<MatrixClient>;
        room = mkStubRoom("!direct", undefined, undefined) as MockedObject<Room>;
        room.maySendMessage.mockReturnValue(true);
        const dis = { dispatch: vi.fn() } as Partial<MatrixDispatcher> as MockedObject<MatrixDispatcher>;
        vm = new RoomUploadViewModel(room, client, TimelineRenderingType.Room, dis, undefined, undefined, () => {});
    });

    afterEach(() => {
        vm.dispose();
        vi.restoreAllMocks();
    });

    it("marks folders, and files over the server's limit, as sent from this computer in the tray", async () => {
        vi.spyOn(DirectShareManager.instance, "classify").mockResolvedValue(["folder", "file", "file"]);
        const big = new File(["x"], "world.zip");
        Object.defineProperty(big, "size", { value: 20_000_000 });
        const files = [new File([""], "Modpack"), big, new File(["notes"], "notes.txt")];

        await vm.initiateViaInputFiles(files);
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(vm.getSnapshot().attachments).toEqual([
            expect.objectContaining({ name: "Modpack", kind: "folder", direct: true }),
            expect.objectContaining({ name: "world.zip", kind: "file", direct: true }),
            expect.not.objectContaining({ direct: true }),
        ]);
    });

    it("offers to share a folder, and shares the one picked", async () => {
        const folder = {
            id: "b",
            role: "share" as const,
            name: "Modpack",
            kind: "folder" as const,
            size: 1,
            files: [],
            location: "/m",
            complete: true,
            state: null,
        };
        vi.spyOn(DirectShareManager.instance, "pickFolder").mockResolvedValue(folder);
        const shareDirectly = vi.spyOn(ContentMessages.sharedInstance(), "shareDirectly").mockResolvedValue(undefined);
        vi.spyOn(PosthogAnalytics.instance, "trackEvent").mockImplementation(() => {});

        expect(vm.getSnapshot().options).toEqual([
            expect.objectContaining({ type: "local" }),
            expect.objectContaining({ type: "direct-folder", label: "Share a folder" }),
        ]);
        vm.onUploadOptionSelected("direct-folder");
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(shareDirectly).toHaveBeenCalledWith(
            folder,
            "!direct",
            undefined,
            undefined,
            client,
            TimelineRenderingType.Room,
        );
    });
});
