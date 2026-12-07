/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import {
    _t,
    type AttachmentTrayViewActions,
    type AttachmentTrayViewSnapshot,
    BaseViewModel,
    type PendingAttachment,
    type PendingAttachmentKind,
    type UploadButtonViewActions,
    type UploadButtonViewSnapshot,
    useCreateAutoDisposedViewModel,
} from "@element-hq/web-shared-components";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { AttachmentIcon, FolderIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import React, {
    type ChangeEventHandler,
    createContext,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useRef,
} from "react";
import {
    type MatrixClient,
    type Room,
    type IEventRelation,
    type MatrixEvent,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";

import type { ComposerApiFileUploadOption } from "@element-hq/element-web-module-api";
import { useScopedRoomContext } from "../../contexts/ScopedRoomContext";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import ContentMessages, { type MediaCaption } from "../../ContentMessages";
import SettingsStore from "../../settings/SettingsStore";
import { TimelineRenderingType } from "../../contexts/RoomContext";
import { chromeFileInputFix } from "../../utils/BrowserWorkarounds";
import type { MatrixDispatcher } from "../../dispatcher/dispatcher";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { ModuleApi } from "../../modules/Api";
import { ModuleComposerApiEvents } from "../../modules/ComposerApi";
import { Action } from "../../dispatcher/actions";
import type { ComposerInsertFilesPayload } from "../../dispatcher/payloads/ComposerInsertFilePayload";
import { useDispatcher } from "../../hooks/useDispatcher";
import type { ActionPayload } from "../../dispatcher/payloads";
import { type AttachmentOpen } from "@matrix-org/analytics-events/types/typescript/AttachmentOpen";
import { PosthogAnalytics } from "../../PosthogAnalytics";
import Modal from "../../Modal";
import ImageView from "../../components/views/elements/ImageView";
import { DirectShareManager } from "../../direct-share/DirectShareManager";
import type { AttachmentCancel } from "@matrix-org/analytics-events/types/typescript/AttachmentCancel";

const logger = rootLogger.getChild("RoomUploadViewModel");

/** The upload menu's option for sharing a folder straight from this computer. */
const DIRECT_FOLDER_OPTION = "direct-folder";

interface RoomUploadViewSnapshot extends UploadButtonViewSnapshot, AttachmentTrayViewSnapshot {
    mayDragAndDropFile: boolean;
}

/** The composer each room or thread's upload model serves, so the composer can find the files waiting to go. */
function composerKey(roomId: string, threadRelation: IEventRelation | undefined): string {
    return `${roomId}|${threadRelation?.event_id ?? ""}`;
}

function kindOf(file: File): PendingAttachmentKind {
    const [major] = file.type.split("/");
    return major === "image" || major === "video" || major === "audio" ? major : "file";
}

export class RoomUploadViewModel
    extends BaseViewModel<RoomUploadViewSnapshot, Record<string, never>>
    implements UploadButtonViewActions, AttachmentTrayViewActions
{
    private static readonly byComposer = new Map<string, RoomUploadViewModel>();

    /**
     * The upload model for a room's composer, or a thread's when given the thread's root event ID.
     */
    public static forComposer(roomId: string, threadRootId?: string | null): RoomUploadViewModel | undefined {
        return RoomUploadViewModel.byComposer.get(`${roomId}|${threadRootId ?? ""}`);
    }

    private readonly uploadSelectFns = new Map<string, ComposerApiFileUploadOption["onSelected"]>();
    /** Files waiting in the attachment tray, by their tray ID. */
    private readonly pendingFiles = new Map<string, File>();
    private nextPendingId = 0;
    private composerKey: string;
    public constructor(
        private readonly room: Room,
        private readonly client: MatrixClient,
        private readonly timelineRenderingType: TimelineRenderingType,
        private readonly dispatcher: MatrixDispatcher,
        private replyToEvent: MatrixEvent | undefined,
        private threadRelation: IEventRelation | undefined,
        public readonly openUploadDialog: () => void,
        private readonly moduleComposerApi = ModuleApi.instance.composer,
    ) {
        super(
            {},
            {
                options: [],
                mayDragAndDropFile: false,
                attachments: [],
            },
        );
        this.composerKey = composerKey(room.roomId, threadRelation);
        RoomUploadViewModel.byComposer.set(this.composerKey, this);
        this.disposables.track(() => {
            if (RoomUploadViewModel.byComposer.get(this.composerKey) === this) {
                RoomUploadViewModel.byComposer.delete(this.composerKey);
            }
            this.revokePreviews(this.snapshot.current.attachments);
        });
        // Initial check.
        this.updateOptions();
        // Configure upload functions
        for (const option of moduleComposerApi.fileUploadOptions) {
            this.uploadSelectFns.set(option.type, option.onSelected);
        }
        this.uploadSelectFns.set("local", this.openUploadDialog);
        this.uploadSelectFns.set(DIRECT_FOLDER_OPTION, this.shareFolder);
        this.disposables.trackListener(room, RoomEvent.CurrentStateUpdated, this.onRoomCurrentStateUpdated);
        this.disposables.trackListener(
            moduleComposerApi,
            ModuleComposerApiEvents.UploaderOptionsChanged,
            // Types issue.
            this.onUploaderOptionsChanged as any,
        );
    }

    private onRoomCurrentStateUpdated = (): void => {
        this.updateOptions();
    };

    private updateOptions(): void {
        const maySendMessage = this.room.maySendMessage();
        this.snapshot.merge({
            mayDragAndDropFile: maySendMessage,
            options: maySendMessage
                ? [
                      {
                          type: "local",
                          label: _t("common|attachment"),
                          icon: AttachmentIcon,
                      },
                      // A folder can only be shared straight from this computer, which needs the desktop app.
                      ...(DirectShareManager.isSupported
                          ? [{ type: DIRECT_FOLDER_OPTION, label: _t("composer|upload_folder"), icon: FolderIcon }]
                          : []),
                      ...this.moduleComposerApi.fileUploadOptions.map((option) => ({
                          type: option.type,
                          label: option.label,
                          icon: option.icon,
                      })),
                  ]
                : [],
        });
    }

    private readonly onUploaderOptionsChanged = (option: ComposerApiFileUploadOption): void => {
        this.uploadSelectFns.set(option.type, option.onSelected);
        this.updateOptions();
    };

    /** Lets the person pick a folder, then shares it straight from this computer. */
    private readonly shareFolder = (): void => {
        void (async (): Promise<void> => {
            const bundle = await DirectShareManager.instance.pickFolder();
            if (!bundle || this.isDisposed) return;
            await ContentMessages.sharedInstance().shareDirectly(
                bundle,
                this.room.roomId,
                this.threadRelation,
                this.replyToEvent,
                this.client,
                this.timelineRenderingType,
            );
        })().catch((error) => logger.warn("Could not share a folder", error));
    };

    public setReplyToEvent = (replyToEvent?: MatrixEvent): void => {
        this.replyToEvent = replyToEvent;
    };

    public setThreadRelation = (threadRelation?: IEventRelation): void => {
        this.threadRelation = threadRelation;
        const key = composerKey(this.room.roomId, threadRelation);
        if (key === this.composerKey) return;
        if (RoomUploadViewModel.byComposer.get(this.composerKey) === this) {
            RoomUploadViewModel.byComposer.delete(this.composerKey);
        }
        this.composerKey = key;
        RoomUploadViewModel.byComposer.set(key, this);
    };

    /**
     * Whether files chosen, dropped or pasted wait in the composer's tray to go with the next message, rather than
     * being confirmed one by one and sent at once.
     */
    private get usesAttachmentTray(): boolean {
        return SettingsStore.getValue("feature_desktop_shell");
    }

    /** Whether the tray holds files to send with the next message. */
    public get hasPendingAttachments(): boolean {
        return this.pendingFiles.size > 0;
    }

    private addPendingFiles(files: File[]): void {
        const added: PendingAttachment[] = files.map((file) => {
            const id = `attachment-${this.nextPendingId++}`;
            this.pendingFiles.set(id, file);
            const kind = kindOf(file);
            return {
                id,
                name: file.name || _t("common|attachment"),
                size: file.size,
                kind,
                previewUrl: kind === "image" || kind === "video" ? URL.createObjectURL(file) : undefined,
            };
        });
        this.snapshot.merge({ attachments: [...this.snapshot.current.attachments, ...added] });
        this.dispatcher.dispatch({ action: Action.FocusSendMessageComposer, context: this.timelineRenderingType });
        void this.markDirectShares(added.map((attachment) => attachment.id));
    }

    /**
     * Marks the folders, and files too big for the homeserver, that will be shared straight from this computer, so
     * the tray says so before they are sent.
     */
    private async markDirectShares(ids: string[]): Promise<void> {
        if (!DirectShareManager.isSupported) return;
        const files = ids.map((id) => this.pendingFiles.get(id)!);
        let kinds: Array<"file" | "folder" | null>;
        let limit: number | null;
        try {
            [kinds, limit] = await Promise.all([
                DirectShareManager.instance.classify(files),
                ContentMessages.sharedInstance().fetchUploadLimit(this.client),
            ]);
        } catch (error) {
            logger.warn("Could not check the files for sharing directly", error);
            return;
        }
        if (this.isDisposed) return;
        const marks = new Map<string, Partial<PendingAttachment>>();
        ids.forEach((id, i) => {
            if (kinds[i] === "folder") marks.set(id, { kind: "folder", direct: true });
            else if (kinds[i] === "file" && limit !== null && files[i].size > limit) marks.set(id, { direct: true });
        });
        if (!marks.size) return;
        this.snapshot.merge({
            attachments: this.snapshot.current.attachments.map((attachment) =>
                marks.has(attachment.id) ? { ...attachment, ...marks.get(attachment.id) } : attachment,
            ),
        });
    }

    private revokePreviews(attachments: PendingAttachment[]): void {
        for (const attachment of attachments) {
            if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
        }
    }

    /** Takes a file out of the tray. */
    public removeAttachment = (id: string): void => {
        const attachment = this.snapshot.current.attachments.find((item) => item.id === id);
        if (!attachment) return;
        this.pendingFiles.delete(id);
        this.revokePreviews([attachment]);
        this.snapshot.merge({ attachments: this.snapshot.current.attachments.filter((item) => item.id !== id) });
    };

    /** Shows a waiting image at full size in the lightbox, so it can be checked before it is sent. */
    public openAttachment = (id: string): void => {
        const attachment = this.snapshot.current.attachments.find((item) => item.id === id);
        if (attachment?.kind !== "image" || !attachment.previewUrl) return;
        Modal.createDialog(
            ImageView,
            { src: attachment.previewUrl, name: attachment.name, fileSize: attachment.size },
            "mx_Dialog_lightbox",
            undefined,
            true,
        );
    };

    /**
     * Sends the files in the tray, in order, with the caption on the first, and empties the tray.
     * @param caption - text written alongside the files, if any
     */
    public sendPendingAttachments = async (caption?: MediaCaption): Promise<void> => {
        const attachments = this.snapshot.current.attachments;
        const files = attachments.map((attachment) => this.pendingFiles.get(attachment.id)!).filter(Boolean);
        this.pendingFiles.clear();
        this.snapshot.merge({ attachments: [] });
        try {
            await ContentMessages.sharedInstance().sendContentListToRoom(
                files,
                this.room.roomId,
                this.threadRelation,
                this.replyToEvent,
                this.client,
                this.timelineRenderingType,
                { skipConfirmation: true, caption },
            );
        } catch (ex) {
            logger.warn("Failed to send the attachment tray", ex);
        } finally {
            this.revokePreviews(attachments);
        }
    };

    public initiateViaInputFiles = async (files: FileList | File[] | null): Promise<void> => {
        if (!this.checkCanUpload()) {
            return;
        }
        const { roomId } = this.room;
        logger.info("initiateViaInputFiles for", roomId);
        if (!files?.length) return;
        if (this.usesAttachmentTray) {
            this.addPendingFiles(Array.from(files));
            return;
        }
        try {
            await ContentMessages.sharedInstance().sendContentListToRoom(
                Array.from(files),
                roomId,
                this.threadRelation,
                this.replyToEvent,
                this.client,
                this.timelineRenderingType,
            );
        } catch (ex) {
            logger.warn("Failed to handle file upload transfer", ex);
        }
    };

    public initiateViaDataTransfer = async (dataTransfer: DataTransfer): Promise<void> => {
        if (!this.checkCanUpload()) {
            return;
        }
        const { roomId } = this.room;
        logger.info("initiateViaDataTransfer for", roomId);
        if (!dataTransfer.files?.length) return;
        if (this.usesAttachmentTray) {
            this.addPendingFiles(Array.from(dataTransfer.files));
            return;
        }

        try {
            await ContentMessages.sharedInstance().sendContentListToRoom(
                Array.from(dataTransfer.files),
                roomId,
                this.threadRelation,
                this.replyToEvent,
                this.client,
                this.timelineRenderingType,
            );
        } catch (ex) {
            logger.warn("Failed to handle drag and drop data transfer", ex);
        }
    };

    public onUploadOptionSelected = (type: ComposerApiFileUploadOption["type"]): void => {
        const fn = this.uploadSelectFns.get(type);
        if (!fn) {
            throw new Error("Unexpectedly called onUploadOptionSelected with an unknown type");
        }
        // At the point of this function being called, we should be in a state that is either rendering a room
        // or timeline.
        if (![TimelineRenderingType.Room, TimelineRenderingType.Thread].includes(this.timelineRenderingType)) {
            throw new Error("TimelineRenderingType must be Room or Thread");
        }
        PosthogAnalytics.instance.trackEvent<AttachmentOpen>({
            eventName: "AttachmentOpen",
            isReply: !!this.replyToEvent,
            inThread: !!this.threadRelation,
            kind: type,
        });
        void fn(
            this.room.roomId,
            {
                view: this.timelineRenderingType === TimelineRenderingType.Room ? "room" : "thread",
            },
            {
                inReplyToEventId: this.replyToEvent?.getId(),
                relType: this.threadRelation?.rel_type,
            },
        );
    };

    private checkCanUpload(): boolean {
        if (this.client.isGuest()) {
            this.dispatcher.dispatch({ action: "require_registration" });
            return false;
        }
        return true;
    }
}

export const RoomUploadContext = createContext<RoomUploadViewModel | null>(null);

export function useRoomUploadViewModel(): RoomUploadViewModel {
    const ctx = useContext(RoomUploadContext);
    if (!ctx) {
        throw new Error("RoomFileUploadProvider is not present");
    }
    return ctx;
}

export function RoomUploadContextProvider({
    children,
    threadRelation,
}: {
    children: ReactNode;
    threadRelation?: IEventRelation;
}): ReactNode {
    const { room, timelineRenderingType, replyToEvent } = useScopedRoomContext(
        "room",
        "timelineRenderingType",
        "replyToEvent",
    );
    const client = useMatrixClientContext();
    const uploadInput = useRef<HTMLInputElement>(null);

    const openFilePicker = useCallback((): void => {
        if (!uploadInput.current) {
            throw new Error("Input not ready");
        }
        uploadInput.current.click();
    }, [uploadInput]);

    const vm = useCreateAutoDisposedViewModel(() => {
        if (!room) {
            throw new Error("RoomUploadContextProvider must have a room");
        }
        return new RoomUploadViewModel(
            room,
            client,
            // Checked earlier
            timelineRenderingType,
            defaultDispatcher,
            replyToEvent,
            threadRelation,
            openFilePicker,
        );
    });

    useEffect(() => {
        vm.setReplyToEvent(replyToEvent);
    }, [vm, replyToEvent]);

    useEffect(() => {
        vm.setThreadRelation(threadRelation);
    }, [vm, threadRelation]);

    const onInputChange: ChangeEventHandler<HTMLInputElement> = useCallback(
        (ev) => {
            void (async () => {
                try {
                    await vm.initiateViaInputFiles(ev.target.files);
                } finally {
                    // This is the onChange handler for a file form control, but we're
                    // not keeping any state, so reset the value of the form control
                    // to empty.
                    // NB. we need to set 'value': the 'files' property is immutable.
                    ev.target.value = "";
                }
            })();
        },
        [vm],
    );

    useEffect(() => {
        const input = uploadInput.current;
        if (!input) {
            return;
        }
        const fn = (): void => {
            PosthogAnalytics.instance.trackEvent<AttachmentCancel>({
                eventName: "AttachmentCancel",
                stage: "Picker",
                isReply: !!replyToEvent,
                inThread: !!threadRelation,
                kind: "local",
            });
        };
        input.addEventListener("cancel", fn);
        return () => input.removeEventListener("cancel", fn);
    });

    useDispatcher(defaultDispatcher, (payload: ActionPayload) => {
        if (payload.action !== Action.ComposerFileInsert) {
            return;
        }
        const fileInsert = payload as ComposerInsertFilesPayload;
        if (fileInsert.timelineRenderingType === timelineRenderingType) {
            logger.info(
                `Got ComposerFileInsert with ${fileInsert.files.length} files`,
                timelineRenderingType,
                threadRelation,
            );
            void vm.initiateViaInputFiles(fileInsert.files);
        }
    });

    // Note, while this logic could be largely replaced with https://developer.mozilla.org/en-US/docs/Web/API/Window/showOpenFilePicker
    // it does not enjoy support across all our target platforms.
    // Therefore, we use the invisible input element trick.

    return (
        <RoomUploadContext.Provider value={vm}>
            <>
                {children}
                <input
                    ref={uploadInput}
                    type="file"
                    data-testid="room-upload-context-input"
                    style={{ display: "none" }}
                    multiple
                    onClick={chromeFileInputFix}
                    onChange={onInputChange}
                />
            </>
        </RoomUploadContext.Provider>
    );
}
