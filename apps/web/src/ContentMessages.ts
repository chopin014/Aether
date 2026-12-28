/*
Copyright 2024 New Vector Ltd.
Copyright 2020 The Matrix.org Foundation C.I.C.
Copyright 2019 New Vector Ltd
Copyright 2015, 2016 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import {
    type IContent,
    type MatrixClient,
    MsgType,
    ConnectionError,
    HTTPError,
    type IEventRelation,
    type ISendEventResponse,
    type MatrixEvent,
    type UploadOpts,
    type UploadProgress,
    THREAD_RELATION_TYPE,
} from "matrix-js-sdk/src/matrix";
import {
    type ImageInfo,
    type AudioInfo,
    type VideoInfo,
    type EncryptedFile,
    type MediaEventContent,
    type MediaEventInfo,
    type RoomMessageEventContent,
    type RoomMessageTextEventContent,
} from "matrix-js-sdk/src/types";
import encrypt from "matrix-encrypt-attachment";
import extractPngChunks from "png-chunks-extract";
import { logger } from "matrix-js-sdk/src/logger";
import { removeElement } from "matrix-js-sdk/src/utils";
import type { AttachmentSend } from "@matrix-org/analytics-events/types/typescript/AttachmentSend";
import type { AttachmentCancel } from "@matrix-org/analytics-events/types/typescript/AttachmentCancel";
import { type DirectShareBundle } from "shared-types";

import dis from "./dispatcher/dispatcher";
import { type ActionPayload } from "./dispatcher/payloads";
import { MatrixClientPeg } from "./MatrixClientPeg";
import { _t } from "./languageHandler";
import Modal from "./Modal";
import Spinner from "./components/views/elements/Spinner";
import { Action } from "./dispatcher/actions";
import {
    type UploadCanceledPayload,
    type UploadErrorPayload,
    type UploadFinishedPayload,
    type UploadProgressPayload,
    type UploadStartedPayload,
} from "./dispatcher/payloads/UploadPayload";
import { RoomUpload, type UploadFailure } from "./models/RoomUpload";
import SettingsStore from "./settings/SettingsStore";
import { decorateStartSendingTime, sendRoundTripMetric } from "./sendTimePerformanceMetrics";
import { TimelineRenderingType } from "./contexts/RoomContext";
import { addReplyToMessageContent } from "./utils/Reply";
import ErrorDialog from "./components/views/dialogs/ErrorDialog";
import UploadFailureDialog from "./components/views/dialogs/UploadFailureDialog";
import UploadConfirmDialog from "./components/views/dialogs/UploadConfirmDialog";
import { createThumbnail } from "./utils/image-media";
import { attachMentions, attachRelation } from "./utils/messages.ts";
import { doMaybeLocalRoomAction } from "./utils/local-room";
import { blobIsAnimated } from "./utils/Image.ts";
import { PosthogAnalytics } from "./PosthogAnalytics.ts";
import { cacheUploadedMedia } from "./utils/UploadedMediaCache";
import { DirectShareManager } from "./direct-share/DirectShareManager";
import { makeVideoPreview } from "./direct-share/videoPreview";
import { askDirectShareConsent, confirmDirectShareSend } from "./components/views/direct-share/DirectShareDialog";

// scraped out of a macOS hidpi (5660ppm) screenshot png
//                  5669 px (x-axis)      , 5669 px (y-axis)      , per metre
const PHYS_HIDPI = [0x00, 0x00, 0x16, 0x25, 0x00, 0x00, 0x16, 0x25, 0x01];

export class UploadCanceledError extends Error {}
export class UploadFailedError extends Error {
    public constructor(cause: any) {
        super();
        this.cause = cause;
    }
}

interface IMediaConfig {
    "m.upload.size"?: number;
}

/**
 * Load a file into a newly created image element.
 *
 * @param {File} imageFile The file to load in an image element.
 * @returns {Promise} A promise that resolves with the html image element.
 */
async function loadImageElement(imageFile: File): Promise<{
    width: number;
    height: number;
    img: HTMLImageElement;
}> {
    // Load the file into an html element
    const img = new Image();
    const objectUrl = URL.createObjectURL(imageFile);
    const imgPromise = new Promise((resolve, reject) => {
        img.onload = function (): void {
            URL.revokeObjectURL(objectUrl);
            resolve(img);
        };
        img.onerror = function (e): void {
            reject(e);
        };
    });
    img.src = objectUrl;

    // check for hi-dpi PNGs and fudge display resolution as needed.
    // this is mainly needed for macOS screencaps
    let parsePromise = Promise.resolve(false);
    if (imageFile.type === "image/png") {
        // in practice macOS happens to order the chunks so they fall in
        // the first 0x1000 bytes (thanks to a massive ICC header).
        // Thus we could slice the file down to only sniff the first 0x1000
        // bytes (but this makes extractPngChunks choke on the corrupt file)
        const headers = imageFile; //.slice(0, 0x1000);
        parsePromise = readFileAsArrayBuffer(headers)
            .then((arrayBuffer) => {
                const buffer = new Uint8Array(arrayBuffer);
                const chunks = extractPngChunks(buffer);
                for (const chunk of chunks) {
                    if (chunk.name === "pHYs") {
                        if (chunk.data.byteLength !== PHYS_HIDPI.length) return false;
                        return chunk.data.every((val, i) => val === PHYS_HIDPI[i]);
                    }
                }
                return false;
            })
            .catch((e) => {
                console.error("Failed to parse PNG", e);
                return false;
            });
    }

    const [hidpi] = await Promise.all([parsePromise, imgPromise]);
    const width = hidpi ? img.width >> 1 : img.width;
    const height = hidpi ? img.height >> 1 : img.height;
    return { width, height, img };
}

// Minimum size for image files before we generate a thumbnail for them.
const IMAGE_SIZE_THRESHOLD_THUMBNAIL = 1 << 15; // 32KB
// Minimum size improvement for image thumbnails, if both are not met then don't bother uploading thumbnail.
const IMAGE_THUMBNAIL_MIN_REDUCTION_SIZE = 1 << 16; // 1MB
const IMAGE_THUMBNAIL_MIN_REDUCTION_PERCENT = 0.1; // 10%
// We don't apply these thresholds to video thumbnails as a poster image is always useful
// and videos tend to be much larger.

// Image mime types for which to always include a thumbnail for even if it is larger than the input for wider support.
const ALWAYS_INCLUDE_THUMBNAIL = ["image/avif", "image/webp", "image/svg+xml"];

/**
 * Upload limits, in bytes, that homeservers enforce below the one their media config reports, by server name.
 *
 * matrix.org reports 1 GiB but refuses any upload over 10,000,000 bytes (measured 2026-11-23). Up to about 23 MB it
 * answers 413; past that it resets the connection, which the app can only show as a generic failure, after the
 * person has waited for most of the file to be sent.
 */
const ENFORCED_UPLOAD_LIMITS = new Map<string, number>([["matrix.org", 10_000_000]]);

/**
 * Applies the limit the homeserver is known to enforce, if lower than the one it reports.
 * @param config - The media config the homeserver reported.
 * @param serverName - The homeserver's server name.
 * @returns The config with the limit that the homeserver actually enforces.
 */
export function withEnforcedUploadLimit(config: IMediaConfig, serverName: string | null): IMediaConfig {
    const enforced = serverName ? ENFORCED_UPLOAD_LIMITS.get(serverName) : undefined;
    const reported = config["m.upload.size"];
    if (enforced === undefined || (reported !== undefined && reported <= enforced)) return config;
    return { ...config, "m.upload.size": enforced };
}

/** Whether a file is within the upload limit in a media config, if it has one. */
function isFileSizeAcceptable(file: File, config: IMediaConfig): boolean {
    const limit = config["m.upload.size"];
    return limit === undefined || file.size <= limit;
}

/**
 * Identifies the account and homeserver a media config was fetched for.
 * @param matrixClient - The client the config is fetched with.
 * @returns A key that changes when a different account or homeserver is used.
 */
function mediaConfigOwnerOf(matrixClient: MatrixClient): string {
    return `${matrixClient.getUserId()}|${matrixClient.getHomeserverUrl()}`;
}

/**
 * Read the metadata for an image file and create and upload a thumbnail of the image.
 *
 * @param {MatrixClient} matrixClient A matrixClient to upload the thumbnail with.
 * @param {String} roomId The ID of the room the image will be uploaded in.
 * @param {File} imageFile The image to read and thumbnail.
 * @returns {Promise} A promise that resolves with the attachment info.
 */
async function infoForImageFile(matrixClient: MatrixClient, roomId: string, imageFile: File): Promise<ImageInfo> {
    let thumbnailType = "image/png";
    if (imageFile.type === "image/jpeg") {
        thumbnailType = "image/jpeg";
    }

    // We don't await this immediately so it can happen in the background
    const isAnimatedPromise = blobIsAnimated(imageFile);

    const imageElement = await loadImageElement(imageFile);

    const result = await createThumbnail(imageElement.img, imageElement.width, imageElement.height, thumbnailType);
    const imageInfo = result.info;

    const isAnimated = await isAnimatedPromise;
    if (isAnimated !== undefined) {
        imageInfo["org.matrix.msc4230.is_animated"] = await isAnimatedPromise;
    }

    // For lesser supported image types, always include the thumbnail even if it is larger
    if (!ALWAYS_INCLUDE_THUMBNAIL.includes(imageFile.type)) {
        // we do all sizing checks here because we still rely on thumbnail generation for making a blurhash from.
        const sizeDifference = imageFile.size - imageInfo.thumbnail_info!.size!;
        if (
            // image is small enough already
            imageFile.size <= IMAGE_SIZE_THRESHOLD_THUMBNAIL ||
            // thumbnail is not sufficiently smaller than original
            (sizeDifference <= IMAGE_THUMBNAIL_MIN_REDUCTION_SIZE &&
                sizeDifference <= imageFile.size * IMAGE_THUMBNAIL_MIN_REDUCTION_PERCENT)
        ) {
            delete imageInfo["thumbnail_info"];
            return imageInfo;
        }
    }

    const uploadResult = await uploadFile(matrixClient, roomId, result.thumbnail);

    imageInfo["thumbnail_url"] = uploadResult.url;
    imageInfo["thumbnail_file"] = uploadResult.file;
    return imageInfo;
}

/**
 * Load a file into a newly created audio element and load the metadata
 *
 * @param {File} audioFile The file to load in an audio element.
 * @returns {Promise} A promise that resolves with the audio element.
 */
function loadAudioElement(audioFile: File): Promise<HTMLAudioElement> {
    return new Promise((resolve, reject) => {
        // Load the file into a html element
        const audio = document.createElement("audio");
        audio.preload = "metadata";
        audio.muted = true;

        const reader = new FileReader();

        reader.onload = function (ev): void {
            audio.onloadedmetadata = async function (): Promise<void> {
                resolve(audio);
            };
            audio.onerror = function (e): void {
                reject(e);
            };

            audio.src = ev.target?.result as string;
        };
        reader.onerror = function (e): void {
            reject(e);
        };
        reader.readAsDataURL(audioFile);
    });
}

/**
 * Read the metadata for an audio file.
 *
 * @param {File} audioFile The audio to read.
 * @returns {Promise} A promise that resolves with the attachment info.
 */
async function infoForAudioFile(audioFile: File): Promise<AudioInfo> {
    const audio = await loadAudioElement(audioFile);
    return { duration: Math.ceil(audio.duration * 1000) };
}

/**
 * Load a file into a newly created video element and pull some strings
 * in an attempt to guarantee the first frame will be showing.
 *
 * @param {File} videoFile The file to load in a video element.
 * @returns {Promise} A promise that resolves with the video element.
 */
function loadVideoElement(videoFile: File): Promise<HTMLVideoElement> {
    return new Promise((resolve, reject) => {
        // Load the file into a html element
        const video = document.createElement("video");
        video.preload = "metadata";
        video.playsInline = true;
        video.muted = true;

        const reader = new FileReader();

        reader.onload = function (ev): void {
            // Wait until we have enough data to thumbnail the first frame.
            video.onloadeddata = async function (): Promise<void> {
                resolve(video);
                video.pause();
            };
            video.onerror = function (e): void {
                reject(e);
            };

            let dataUrl = ev.target?.result as string;
            // Chrome chokes on quicktime but likes mp4, and `file.type` is
            // read only, so do this horrible hack to unbreak quicktime
            if (dataUrl?.startsWith("data:video/quicktime;")) {
                dataUrl = dataUrl.replace("data:video/quicktime;", "data:video/mp4;");
            }

            video.src = dataUrl;
            video.load();
            void video.play();
        };
        reader.onerror = function (e): void {
            reject(e);
        };
        reader.readAsDataURL(videoFile);
    });
}

/**
 * Read the metadata for a video file and create and upload a thumbnail of the video.
 *
 * @param {MatrixClient} matrixClient A matrixClient to upload the thumbnail with.
 * @param {String} roomId The ID of the room the video will be uploaded to.
 * @param {File} videoFile The video to read and thumbnail.
 * @returns {Promise} A promise that resolves with the attachment info.
 */
function infoForVideoFile(matrixClient: MatrixClient, roomId: string, videoFile: File): Promise<VideoInfo> {
    const thumbnailType = "image/jpeg";

    const videoInfo: VideoInfo = {};
    return loadVideoElement(videoFile)
        .then((video) => {
            videoInfo.duration = Math.ceil(video.duration * 1000);
            return createThumbnail(video, video.videoWidth, video.videoHeight, thumbnailType);
        })
        .then((result) => {
            Object.assign(videoInfo, result.info);
            return uploadFile(matrixClient, roomId, result.thumbnail);
        })
        .then((result) => {
            videoInfo.thumbnail_url = result.url;
            videoInfo.thumbnail_file = result.file;
            return videoInfo;
        });
}

/**
 * Read the file as an ArrayBuffer.
 * @param {File} file The file to read
 * @returns {Promise} A promise that resolves with an ArrayBuffer when the file
 *   is read.
 */
function readFileAsArrayBuffer(file: File | Blob): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = function (e): void {
            resolve(e.target?.result as ArrayBuffer);
        };
        reader.onerror = function (e): void {
            reject(e);
        };
        reader.readAsArrayBuffer(file);
    });
}

/**
 * Upload the file to the content repository.
 * If the room is encrypted then encrypt the file before uploading.
 *
 * @param {MatrixClient} matrixClient The matrix client to upload the file with.
 * @param {String} roomId The ID of the room being uploaded to.
 * @param {File} file The file to upload.
 * @param {Function?} progressHandler optional callback to be called when a chunk of
 *    data is uploaded.
 * @param {AbortController?} controller optional abortController to use for this upload.
 * @returns {Promise} A promise that resolves with an object.
 *  If the file is unencrypted then the object will have a "url" key.
 *  If the file is encrypted then the object will have a "file" key.
 */
export async function uploadFile(
    matrixClient: MatrixClient,
    roomId: string,
    file: File | Blob,
    progressHandler?: UploadOpts["progressHandler"],
    controller?: AbortController,
): Promise<{ url?: string; file?: EncryptedFile }> {
    const abortController = controller ?? new AbortController();

    // If the room is encrypted then encrypt the file before uploading it.
    if (await matrixClient.getCrypto()?.isEncryptionEnabledInRoom(roomId)) {
        // First read the file into memory.
        const data = await readFileAsArrayBuffer(file);
        if (abortController.signal.aborted) throw new UploadCanceledError();

        // Then encrypt the file.
        const encryptResult = await encrypt.encryptAttachment(data);
        if (abortController.signal.aborted) throw new UploadCanceledError();

        // Pass the encrypted data as a Blob to the uploader.
        const blob = new Blob([encryptResult.data]);

        let url: string;
        try {
            ({ content_uri: url } = await matrixClient.uploadContent(blob, {
                progressHandler,
                abortController,
                includeFilename: false,
                type: "application/octet-stream",
            }));
        } catch (e) {
            if (abortController.signal.aborted) throw new UploadCanceledError();
            console.error("Failed to upload file", e);
            throw new UploadFailedError(e);
        }
        if (abortController.signal.aborted) throw new UploadCanceledError();

        cacheUploadedMedia(url, file);

        // If the attachment is encrypted then bundle the URL along with the information
        // needed to decrypt the attachment and add it under a file key.
        return {
            file: {
                ...encryptResult.info,
                url,
            } as EncryptedFile,
        };
    } else {
        let url: string;
        try {
            ({ content_uri: url } = await matrixClient.uploadContent(file, { progressHandler, abortController }));
        } catch (e) {
            if (abortController.signal.aborted) throw new UploadCanceledError();
            console.error("Failed to upload file", e);
            throw new UploadFailedError(e);
        }
        if (abortController.signal.aborted) throw new UploadCanceledError();
        cacheUploadedMedia(url, file);
        // If the attachment isn't encrypted then include the URL directly.
        return { url };
    }
}

/**
 * Text sent with an upload as its caption. Following the Matrix spec, the media event then carries the file name in
 * `filename` and the caption in `body`, with an optional formatted version.
 */
export interface MediaCaption {
    "body": string;
    "format"?: RoomMessageTextEventContent["format"];
    "formatted_body"?: string;
    "m.mentions"?: RoomMessageEventContent["m.mentions"];
}

/** Options for {@link ContentMessages.sendContentListToRoom}. */
export interface SendContentListOptions {
    /** Send without asking about each file, because the person already reviewed them, as in the attachment tray. */
    skipConfirmation?: boolean;
    /** Text to send as the caption of the first file. */
    caption?: MediaCaption;
}

/** Whether two relations put a message in the same place: the same thread, or none. */
function isSameRelation(a: IEventRelation | undefined, b: IEventRelation | undefined): boolean {
    return a && b ? a.rel_type === b.rel_type && a.event_id === b.event_id : !a && !b;
}

function failureOf(error: unknown): UploadFailure {
    if (error instanceof HTTPError && error.httpStatus === 413) return "too-big";
    if (error instanceof Error && error.message.includes("direct-share:changed")) return "changed";
    if (!navigator.onLine) return "offline";
    // A request cut short by the network ends the same way as one that was stopped, and those do not come here.
    const dropped = error instanceof ConnectionError || (error instanceof DOMException && error.name === "AbortError");
    return dropped ? "connection" : "other";
}

export default class ContentMessages {
    private inprogress: RoomUpload[] = [];
    /** Files that were not sent, until the person sends them again or gives up on them. */
    private failed: Array<{ upload: RoomUpload; client: MatrixClient }> = [];
    /** Where the uploads are on screen, one entry for each view of them. */
    private readonly views = new Set<{ roomId: string; relation?: IEventRelation }>();
    private mediaConfig: IMediaConfig | null = null;
    /** The account and homeserver that {@link mediaConfig} was fetched for. */
    private mediaConfigOwner: string | null = null;

    public constructor() {
        dis.register((payload: ActionPayload) => {
            if (payload.action === Action.OnLoggedOut) {
                // Nothing of the account is left behind, nor fails later on.
                this.failed = [];
                for (const upload of this.inprogress) upload.abort();
            } else if (payload.action === Action.ClientStarted) {
                // Signing in again after the server ended the session makes a new client; the old one sends nothing.
                const client = MatrixClientPeg.get();
                this.failed = this.failed.filter((entry) => entry.client === client);
            }
        });
    }

    public sendStickerContentToRoom(
        url: string,
        roomId: string,
        threadId: string | null,
        info: ImageInfo,
        text: string,
        matrixClient: MatrixClient,
    ): Promise<ISendEventResponse> {
        return doMaybeLocalRoomAction(
            roomId,
            (actualRoomId: string) => matrixClient.sendStickerMessage(actualRoomId, threadId, url, info, text),
            matrixClient,
        ).catch((e) => {
            logger.warn(`Failed to send content with URL ${url} to room ${roomId}`, e);
            throw e;
        });
    }

    public getUploadLimit(): number | null {
        return this.mediaConfig?.["m.upload.size"] ?? null;
    }

    /** The homeserver's upload limit for this account, fetching it if needed; null when there is none. */
    public async fetchUploadLimit(matrixClient: MatrixClient): Promise<number | null> {
        return (await this.fetchMediaConfig(matrixClient))["m.upload.size"] ?? null;
    }

    /**
     * Sends a list of files to a room.
     * @param files - The files to send.
     * @param roomId - The ID of the room to send the files to.
     * @param relation - The relation to the event being replied to.
     * @param replyToEvent - The event being replied to, if any.
     * @param matrixClient - The Matrix client to use for sending the files.
     * @param context - The context in which the files are being sent.
     * @param options - Whether to skip the confirmation dialog, and a caption for the first file.
     * @returns A promise that resolves when the files have been sent.
     */
    public async sendContentListToRoom(
        files: File[],
        roomId: string,
        relation: IEventRelation | undefined,
        replyToEvent: MatrixEvent | undefined,
        matrixClient: MatrixClient,
        context = TimelineRenderingType.Room,
        options: SendContentListOptions = {},
    ): Promise<void> {
        if (matrixClient.isGuest()) {
            dis.dispatch({ action: "require_registration" });
            return;
        }

        // The limits belong to one account's homeserver. Files are checked against what this account's own fetch
        // returned: a fetch made for an account signed out of meanwhile can still finish and fill the cache.
        let mediaConfig = this.mediaConfigFor(matrixClient);
        if (!mediaConfig) {
            // hot-path optimization to not flash a spinner if we don't need to
            const modal = Modal.createDialog(Spinner, undefined, "mx_Dialog_spinner");
            const fetched = await Promise.race([this.fetchMediaConfig(matrixClient), modal.finished.then(() => null)]);
            if (!fetched) {
                // User cancelled by clicking away on the spinner
                return;
            }
            modal.close();
            mediaConfig = fetched;
        }

        // Folders, and files too big for the homeserver, can go straight from this computer instead.
        const direct = await this.directSharesOf(files, mediaConfig);
        const tooBigFiles: File[] = [];
        const okFiles: File[] = [];

        for (const file of files) {
            if (direct.has(file)) continue;
            if (isFileSizeAcceptable(file, mediaConfig)) {
                okFiles.push(file);
            } else {
                tooBigFiles.push(file);
            }
        }

        if (tooBigFiles.length > 0) {
            const { finished } = Modal.createDialog(UploadFailureDialog, {
                badFiles: tooBigFiles,
                totalFiles: files.length,
                // Only files over a limit are too big, so there is one.
                uploadLimit: mediaConfig["m.upload.size"]!,
            });
            const [shouldContinue] = await finished;
            if (!shouldContinue) return;
        }

        const directBundles = direct.size
            ? await this.prepareDirectShares([...direct], mediaConfig, !!options.skipConfirmation)
            : [];

        let uploadAll = !!options.skipConfirmation;
        // Promise to complete before sending next file into room, used for synchronisation of file-sending
        // to match the order the files were specified in
        let promBefore: Promise<any> = Promise.resolve();
        const sentFileTypes: string[] = [];
        for (let i = 0; i < okFiles.length; ++i) {
            const file = okFiles[i];
            const loopPromiseBefore = promBefore;

            if (!uploadAll) {
                const { finished } = Modal.createDialog(UploadConfirmDialog, {
                    file,
                    currentIndex: i,
                    totalFiles: okFiles.length,
                });
                const [shouldContinue, shouldUploadAll] = await finished;
                if (!shouldContinue) break;
                if (shouldUploadAll) {
                    uploadAll = true;
                }
            }
            sentFileTypes.push(file.type.split("/")[0]);

            promBefore = doMaybeLocalRoomAction(
                roomId,
                (actualRoomId) =>
                    this.sendContentToRoom(
                        file,
                        actualRoomId,
                        relation,
                        matrixClient,
                        replyToEvent ?? undefined,
                        loopPromiseBefore,
                        // The caption goes with the first file, so it reads first wherever the files are shown.
                        i === 0 ? options.caption : undefined,
                    ),
                matrixClient,
            );
        }

        if (directBundles.length && options.caption?.body.trim() && !sentFileTypes.length) {
            // No uploaded file carries the caption, so it goes first on its own.
            const caption = options.caption;
            const loopPromiseBefore = promBefore;
            promBefore = doMaybeLocalRoomAction(
                roomId,
                (actualRoomId) =>
                    this.sendCaption(caption, actualRoomId, relation, matrixClient, replyToEvent, loopPromiseBefore),
                matrixClient,
            );
        }
        for (const { bundle, file } of directBundles) {
            const loopPromiseBefore = promBefore;
            promBefore = doMaybeLocalRoomAction(
                roomId,
                (actualRoomId) =>
                    this.sendDirectShare(
                        bundle,
                        file,
                        actualRoomId,
                        relation,
                        matrixClient,
                        replyToEvent,
                        loopPromiseBefore,
                    ),
                matrixClient,
            );
        }

        if (sentFileTypes.length) {
            // Find the most common type.
            const [type] = sentFileTypes.sort(
                (a, b) => sentFileTypes.filter((v) => v === b).length - sentFileTypes.filter((v) => v === a).length,
            );
            PosthogAnalytics.instance.trackEvent<AttachmentSend>({
                eventName: "AttachmentSend",
                isReply: !!replyToEvent,
                inThread: relation?.rel_type === "m.thread",
                count: okFiles.length,
                kind: "local",
                type,
            });
        } else {
            PosthogAnalytics.instance.trackEvent<AttachmentCancel>({
                eventName: "AttachmentCancel",
                isReply: !!replyToEvent,
                inThread: relation?.rel_type === "m.thread",
                kind: "local",
                stage: "Confirmation",
            });
        }

        if (replyToEvent) {
            // Clear event being replied to
            dis.dispatch({
                action: "reply_to_event",
                event: null,
                context,
            });
        }

        // Focus the correct composer
        dis.dispatch({
            action: Action.FocusSendMessageComposer,
            context,
        });
    }

    public getCurrentUploads(relation?: IEventRelation): RoomUpload[] {
        return this.inprogress.filter((upload) => isSameRelation(relation, upload.relation) && !upload.cancelled);
    }

    /**
     * The files to show as being sent in a room or thread, in the order they were: those on their way whose message is
     * not in the timeline yet, and those that were not sent.
     */
    public getShownUploads(matrixClient: MatrixClient, roomId: string, relation?: IEventRelation): RoomUpload[] {
        const current = this.getCurrentUploads(relation).filter((upload) => !upload.handedOver);
        const failed = this.failed
            .filter(({ upload, client }) => client === matrixClient && isSameRelation(relation, upload.relation))
            .map(({ upload }) => upload);
        return [...failed, ...current].filter((upload) => upload.roomId === roomId).sort((a, b) => a.id - b.id);
    }

    /**
     * Says that a room or thread's uploads are on screen, so a failure shows there and needs no dialog.
     * @returns Says that they no longer are.
     */
    public watchUploads(roomId: string, relation?: IEventRelation): () => void {
        const view = { roomId, relation };
        this.views.add(view);
        return () => void this.views.delete(view);
    }

    /** Sends a file again that was not sent. */
    public retryUpload(upload: RoomUpload): void {
        if (this.dismissUpload(upload)) upload.retry?.();
    }

    /** Gives up on a file that was not sent. */
    public dismissUpload(upload: RoomUpload): boolean {
        const removed = removeElement(this.failed, (entry) => entry.upload === upload);
        if (removed) dis.dispatch<UploadCanceledPayload>({ action: Action.UploadCanceled, upload });
        return removed;
    }

    /**
     * Keeps a file that was not sent where it would have been, and says so in a dialog if that is not on screen.
     * @param description - What went wrong, for the dialog.
     */
    private fail(upload: RoomUpload, client: MatrixClient, error: unknown, description: string): void {
        // Unwrap UploadFailedError to get the underlying error
        upload.failure = failureOf(error instanceof UploadFailedError && error.cause ? error.cause : error);
        this.failed.push({ upload, client });
        const visible = [...this.views].some(
            ({ roomId, relation }) => roomId === upload.roomId && isSameRelation(relation, upload.relation),
        );
        if (!visible) Modal.createDialog(ErrorDialog, { title: _t("upload_failed_title"), description });
        dis.dispatch<UploadErrorPayload>({ action: Action.UploadFailed, upload, error });
    }

    /** Leaves the rest to the message in the timeline, which goes out next. */
    private handOver(upload: RoomUpload, client: MatrixClient): void {
        // There is no such message for a room that was left and forgotten meanwhile, so a failure is still ours to tell.
        if (!client.getRoom(upload.roomId)) return;
        upload.handedOver = true;
        dis.dispatch<UploadProgressPayload>({ action: Action.UploadProgress, upload });
    }

    public cancelUpload(upload: RoomUpload): void {
        upload.abort();
        dis.dispatch<UploadCanceledPayload>({ action: Action.UploadCanceled, upload });
    }

    public async sendContentToRoom(
        file: File,
        roomId: string,
        relation: IEventRelation | undefined,
        matrixClient: MatrixClient,
        replyToEvent: MatrixEvent | undefined,
        promBefore?: Promise<any>,
        caption?: MediaCaption,
    ): Promise<void> {
        const fileName = file.name || _t("common|attachment");
        const content: Omit<MediaEventContent, "info"> & {
            "info": Partial<MediaEventInfo>;
            "filename"?: string;
            "format"?: MediaCaption["format"];
            "formatted_body"?: string;
            "m.mentions"?: MediaCaption["m.mentions"];
        } = {
            body: fileName,
            info: {
                size: file.size,
            },
            msgtype: MsgType.File, // set more specifically later
        };

        if (caption?.body.trim()) {
            content.filename = fileName;
            content.body = caption.body;
            if (caption.format && caption.formatted_body) {
                content.format = caption.format;
                content.formatted_body = caption.formatted_body;
            }
        }

        if (caption?.["m.mentions"]) {
            // The caption's mentions already include whoever is being replied to.
            content["m.mentions"] = caption["m.mentions"];
        } else {
            // Attach mentions, which really only applies if there's a replyToEvent.
            attachMentions(matrixClient.getSafeUserId(), content, null, replyToEvent);
        }
        attachRelation(content, relation);
        if (replyToEvent) {
            addReplyToMessageContent(content, replyToEvent);
        }

        if (SettingsStore.getValue("Performance.addSendMessageTimingMetadata")) {
            decorateStartSendingTime(content);
        }

        // if we have a mime type for the file, add it to the message metadata
        if (file.type) {
            content.info.mimetype = file.type;
        }

        const upload = new RoomUpload(roomId, fileName, relation, file.size, false, file.type || undefined);
        this.inprogress.push(upload);
        dis.dispatch<UploadStartedPayload>({ action: Action.UploadStarted, upload });

        function onProgress(progress: UploadProgress): void {
            upload.onProgress(progress);
            dis.dispatch<UploadProgressPayload>({ action: Action.UploadProgress, upload });
        }

        try {
            if (file.type.startsWith("image/")) {
                content.msgtype = MsgType.Image;
                try {
                    const imageInfo = await infoForImageFile(matrixClient, roomId, file);
                    Object.assign(content.info, imageInfo);
                } catch (e) {
                    if (e instanceof UploadFailedError) {
                        // re-throw to main upload error handler
                        throw e;
                    }
                    // Otherwise we failed to thumbnail, fall back to uploading an m.file
                    logger.error(`Expected file of type "${file.type}" to be an image, but got`, e);
                    content.msgtype = MsgType.File;
                }
            } else if (file.type.startsWith("audio/")) {
                content.msgtype = MsgType.Audio;
                try {
                    const audioInfo = await infoForAudioFile(file);
                    Object.assign(content.info, audioInfo);
                } catch (e) {
                    // Failed to process audio file, fall back to uploading an m.file
                    logger.error(e);
                    content.msgtype = MsgType.File;
                }
            } else if (file.type.startsWith("video/")) {
                content.msgtype = MsgType.Video;
                try {
                    const videoInfo = await infoForVideoFile(matrixClient, roomId, file);
                    Object.assign(content.info, videoInfo);
                } catch (e) {
                    // Failed to thumbnail, fall back to uploading an m.file
                    logger.error(e);
                    content.msgtype = MsgType.File;
                }
            } else {
                content.msgtype = MsgType.File;
            }

            if (upload.cancelled) throw new UploadCanceledError();
            const result = await uploadFile(matrixClient, roomId, file, onProgress, upload.abortController);
            content.file = result.file;
            content.url = result.url;

            if (upload.cancelled) throw new UploadCanceledError();
            // Await previous message being sent into the room
            if (promBefore) await promBefore;

            if (upload.cancelled) throw new UploadCanceledError();
            const threadId = relation?.rel_type === THREAD_RELATION_TYPE.name ? relation.event_id : null;

            this.handOver(upload, matrixClient);
            const response = await matrixClient.sendMessage(roomId, threadId ?? null, content as MediaEventContent);

            if (SettingsStore.getValue("Performance.addSendMessageTimingMetadata")) {
                sendRoundTripMetric(matrixClient, roomId, response.event_id);
            }

            dis.dispatch<UploadFinishedPayload>({ action: Action.UploadFinished, upload });
            dis.dispatch({ action: "message_sent" });
        } catch (error) {
            // Unwrap UploadFailedError to get the underlying error
            const unwrappedError = error instanceof UploadFailedError && error.cause ? error.cause : error;

            // 413: File was too big or upset the server in some way:
            // clear the media size limit so we fetch it again next time we try to upload
            if (unwrappedError instanceof HTTPError && unwrappedError.httpStatus === 413) {
                this.mediaConfig = null;
            }

            if (upload.handedOver) {
                // The file is on the server. The message is in the timeline as not sent, and is sent again from there.
                logger.warn("Could not send the message with a file", unwrappedError);
                dis.dispatch<UploadFinishedPayload>({ action: Action.UploadFinished, upload });
            } else if (!upload.cancelled) {
                const tooBig = unwrappedError instanceof HTTPError && unwrappedError.httpStatus === 413;
                if (!tooBig) {
                    upload.retry = () =>
                        void this.sendContentToRoom(
                            file,
                            roomId,
                            relation,
                            matrixClient,
                            replyToEvent,
                            undefined,
                            caption,
                        );
                }
                const { fileName } = upload;
                this.fail(
                    upload,
                    matrixClient,
                    unwrappedError,
                    tooBig ? _t("upload_failed_size", { fileName }) : _t("upload_failed_generic", { fileName }),
                );
            }
        } finally {
            removeElement(this.inprogress, (e) => e === upload);
        }
    }

    /** The files to share directly from this computer: folders, and files over the homeserver's upload limit. */
    private async directSharesOf(files: File[], config: IMediaConfig): Promise<Set<File>> {
        if (!DirectShareManager.isSupported) return new Set();
        try {
            const kinds = await DirectShareManager.instance.classify(files);
            return new Set(
                files.filter(
                    (file, i) => kinds[i] === "folder" || (kinds[i] === "file" && !isFileSizeAcceptable(file, config)),
                ),
            );
        } catch (error) {
            logger.warn("Could not check the files for sharing directly", error);
            return new Set();
        }
    }

    /**
     * Gets files ready to share directly, once the person agrees. The first time, they learn what it means first.
     * @returns The files to share, with the type of each single file.
     */
    private async prepareDirectShares(
        files: File[],
        config: IMediaConfig,
        reviewed: boolean,
    ): Promise<Array<{ bundle: DirectShareBundle; file: File }>> {
        const manager = DirectShareManager.instance;
        let bundles: Array<DirectShareBundle | null>;
        try {
            bundles = await manager.addFiles(files);
        } catch (error) {
            logger.warn("Could not read the files to share directly", error);
            bundles = [];
        }
        const ready = bundles.flatMap((bundle, i) => (bundle ? [{ bundle, file: files[i] }] : []));
        if (ready.length < files.length) {
            const missing = files.filter((_, i) => !bundles[i]).map((file) => file.name);
            Modal.createDialog(ErrorDialog, {
                title: _t("upload_failed_title"),
                description: _t("room|upload|direct_share_unreadable", { fileName: missing.join(", ") }),
            });
        }
        if (!ready.length) return [];
        // The limit explains why a big file goes this way; a folder could never be uploaded anyway.
        const serverLimit = ready.some(({ bundle }) => bundle.kind === "file")
            ? (config["m.upload.size"] ?? null)
            : null;
        return (await this.confirmDirectShares(
            ready.map(({ bundle }) => bundle),
            serverLimit,
            reviewed,
        ))
            ? ready
            : [];
    }

    /**
     * Asks before sharing files directly; the first time, explains what that means. Forgets them if the answer is no.
     * @param reviewed - Whether the person already saw what they are sending, so only the first-time explanation shows.
     */
    private async confirmDirectShares(
        bundles: DirectShareBundle[],
        serverLimit: number | null,
        reviewed: boolean,
    ): Promise<boolean> {
        const items = bundles.map((bundle) => ({ name: bundle.name, kind: bundle.kind, size: bundle.size }));
        const confirmed = reviewed
            ? await askDirectShareConsent({ mode: "send", items }, serverLimit)
            : await confirmDirectShareSend(items, serverLimit);
        if (!confirmed) {
            for (const bundle of bundles) DirectShareManager.instance.discard(bundle);
        }
        return confirmed;
    }

    /**
     * Shares files already picked on this computer, such as a folder, straight from it.
     * @param bundle - The files, from {@link DirectShareManager.pickFolder}.
     */
    public async shareDirectly(
        bundle: DirectShareBundle,
        roomId: string,
        relation: IEventRelation | undefined,
        replyToEvent: MatrixEvent | undefined,
        matrixClient: MatrixClient,
        context = TimelineRenderingType.Room,
    ): Promise<void> {
        if (!(await this.confirmDirectShares([bundle], null, false))) return;
        if (replyToEvent) dis.dispatch({ action: "reply_to_event", event: null, context });
        dis.dispatch({ action: Action.FocusSendMessageComposer, context });
        await doMaybeLocalRoomAction(
            roomId,
            (actualRoomId) =>
                this.sendDirectShare(
                    bundle,
                    undefined,
                    actualRoomId,
                    relation,
                    matrixClient,
                    replyToEvent,
                    Promise.resolve(),
                ),
            matrixClient,
        );
    }

    /** Sends a caption on its own, for files that are shared directly. */
    private async sendCaption(
        caption: MediaCaption,
        roomId: string,
        relation: IEventRelation | undefined,
        matrixClient: MatrixClient,
        replyToEvent: MatrixEvent | undefined,
        promBefore: Promise<unknown>,
    ): Promise<void> {
        const content: IContent = { msgtype: MsgType.Text, body: caption.body };
        if (caption.format && caption.formatted_body) {
            content.format = caption.format;
            content.formatted_body = caption.formatted_body;
        }
        if (caption["m.mentions"]) {
            content["m.mentions"] = caption["m.mentions"];
        } else {
            attachMentions(matrixClient.getSafeUserId(), content, null, replyToEvent);
        }
        attachRelation(content, relation);
        if (replyToEvent) addReplyToMessageContent(content, replyToEvent);
        await promBefore.catch(() => {});
        const threadId = relation?.rel_type === THREAD_RELATION_TYPE.name ? (relation.event_id ?? null) : null;
        try {
            await matrixClient.sendMessage(roomId, threadId, content as RoomMessageEventContent);
        } catch (error) {
            // The failed message stays in the timeline to resend, like any other.
            logger.warn("Could not send the caption", error);
        }
    }

    /**
     * Shares files straight from this computer, showing their check where the message will be.
     * @param file - The file as the page has it, if a single file was dropped or picked.
     */
    private async sendDirectShare(
        bundle: DirectShareBundle,
        file: File | undefined,
        roomId: string,
        relation: IEventRelation | undefined,
        matrixClient: MatrixClient,
        replyToEvent: MatrixEvent | undefined,
        promBefore: Promise<unknown>,
    ): Promise<void> {
        const folder = bundle.kind === "folder";
        const upload = new RoomUpload(
            roomId,
            bundle.name,
            relation,
            bundle.size,
            true,
            file?.type || undefined,
            folder,
        );
        this.inprogress.push(upload);
        dis.dispatch<UploadStartedPayload>({ action: Action.UploadStarted, upload });
        const threadId = relation?.rel_type === THREAD_RELATION_TYPE.name ? (relation.event_id ?? null) : null;
        try {
            const eventId = await DirectShareManager.instance.share(
                bundle,
                roomId,
                threadId,
                (content) => {
                    attachMentions(matrixClient.getSafeUserId(), content, null, replyToEvent);
                    attachRelation(content, relation);
                    if (replyToEvent) addReplyToMessageContent(content, replyToEvent);
                    this.handOver(upload, matrixClient);
                },
                (loaded, total) => {
                    upload.onProgress({ loaded, total });
                    dis.dispatch<UploadProgressPayload>({ action: Action.UploadProgress, upload });
                },
                () => upload.cancelled,
                {
                    mimetype: file?.type || undefined,
                    before: promBefore,
                    preview: file && bundle.kind === "file" ? makeVideoPreview(file) : undefined,
                },
            );
            if (eventId) {
                dis.dispatch<UploadFinishedPayload>({ action: Action.UploadFinished, upload });
                dis.dispatch({ action: "message_sent" });
            }
        } catch (error) {
            logger.warn("Could not share directly", error);
            if (!upload.cancelled) {
                if (file) {
                    // The files were let go of, so they are picked up again from where they are.
                    upload.retry = () =>
                        void this.shareAgain(file, bundle, roomId, relation, matrixClient, replyToEvent);
                }
                const fileName = bundle.name;
                this.fail(
                    upload,
                    matrixClient,
                    error,
                    failureOf(error) === "changed"
                        ? _t("room|upload|direct_share_changed", { fileName })
                        : _t("room|upload|direct_share_failed", { fileName }),
                );
            }
        } finally {
            removeElement(this.inprogress, (e) => e === upload);
        }
    }

    /** Shares a file or folder again that could not be. */
    private async shareAgain(
        file: File,
        { name }: DirectShareBundle,
        roomId: string,
        relation: IEventRelation | undefined,
        matrixClient: MatrixClient,
        replyToEvent: MatrixEvent | undefined,
    ): Promise<void> {
        const [bundle] = await DirectShareManager.instance.addFiles([file]).catch(() => [null]);
        if (!bundle) {
            // It was moved or deleted since.
            Modal.createDialog(ErrorDialog, {
                title: _t("upload_failed_title"),
                description: _t("room|upload|direct_share_unreadable", { fileName: name }),
            });
            return;
        }
        await this.sendDirectShare(bundle, file, roomId, relation, matrixClient, replyToEvent, Promise.resolve());
    }

    /** The media config fetched for this account and homeserver, if there is one. */
    private mediaConfigFor(matrixClient: MatrixClient): IMediaConfig | null {
        return this.mediaConfigOwner === mediaConfigOwnerOf(matrixClient) ? this.mediaConfig : null;
    }

    /** Fetches this account's media config, or returns the one fetched already. */
    private fetchMediaConfig(matrixClient: MatrixClient): Promise<IMediaConfig> {
        const cached = this.mediaConfigFor(matrixClient);
        if (cached) return Promise.resolve(cached);

        logger.log("[Media Config] Fetching");
        return matrixClient
            .getMediaConfig()
            .then((config) => {
                logger.log("[Media Config] Fetched config:", config);
                return config;
            })
            .catch(() => {
                // Media repo can't or won't report limits, so provide an empty object (no limits).
                logger.log("[Media Config] Could not fetch config, so not limiting uploads.");
                return {};
            })
            .then((reported) => {
                const config = withEnforcedUploadLimit(reported, matrixClient.getDomain());
                this.mediaConfig = config;
                this.mediaConfigOwner = mediaConfigOwnerOf(matrixClient);
                return config;
            });
    }

    public static sharedInstance(): ContentMessages {
        if (window.mxContentMessages === undefined) {
            window.mxContentMessages = new ContentMessages();
        }
        return window.mxContentMessages;
    }
}
