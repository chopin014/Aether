import { type IContent } from "matrix-js-sdk/src/matrix";

import { isTinyFrame } from "./tinyFrame";

/**
 * The msgtype of a message that shares files directly from the sender's computer. The files never go to a
 * homeserver: people who want them get them from the sender, or from others who already downloaded them, over a
 * direct connection (WebRTC). Clients that do not know it show the message's `body`, which says what it is.
 */
export const DIRECT_SHARE_MSGTYPE = "io.aether.direct_share";

/** Where a direct share message keeps what it shares. */
export const DIRECT_SHARE_CONTENT_KEY = "io.aether.direct_share";

/**
 * A hidden room event saying that one of the sender's devices has the files of a direct share, and helps share them.
 * It refers to the share's message with an m.reference relation, and is redacted when the device stops sharing.
 */
export const DIRECT_SHARE_HAVE_EVENT_TYPE = "io.aether.direct_share.have";

/** The encrypted to-device messages that set up the direct connections; see {@link DirectShareSignal}. */
export const DIRECT_SHARE_SIGNAL_TYPE = "io.aether.direct_share.signal";

/**
 * A hint of what a video shows, small enough to travel in the message itself, so that nothing about it is kept on a
 * homeserver. Clients that do not know it ignore it.
 */
export interface DirectSharePreview {
    /** One frame, a few dozen pixels across, as base64 WebP. It is meant to be shown blurred. */
    image: string;
    /** The size of the video itself, in pixels. */
    width: number;
    height: number;
    /** How long it is, in seconds. */
    duration?: number;
}

/** The longest {@link DirectSharePreview.image} there may be; more would weigh on everyone who opens the room. */
export const MAX_PREVIEW_LENGTH = 4096;

/** What a direct share message shares. */
export interface DirectShareInfo {
    /** The version of the format. */
    v: 1;
    /** Picked by the sender, unique to this share. */
    id: string;
    /** The file's name, or the folder's. */
    name: string;
    kind: "file" | "folder";
    /** The size of all the files, in bytes. */
    size: number;
    /** How many files there are. */
    files: number;
    /** The SHA-256 of the share's manifest (see `manifest.ts`), base64 encoded: what makes the bytes trustworthy. */
    manifest: string;
    /** The device that shares it. */
    device_id: string;
    /** The file's MIME type, if a single file and known. */
    mimetype?: string;
    /** For a single video. */
    preview?: DirectSharePreview;
}

/** The content of a {@link DIRECT_SHARE_HAVE_EVENT_TYPE} event. */
export interface DirectShareHaveContent {
    "m.relates_to": { rel_type: "m.reference"; event_id: string };
    /** The device that has the files. */
    "device_id": string;
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parsePreview(preview: Partial<DirectSharePreview> | undefined): DirectSharePreview | undefined {
    if (!preview || typeof preview !== "object") return undefined;
    const { image, width, height, duration } = preview;
    if (typeof image !== "string" || image.length > MAX_PREVIEW_LENGTH) return undefined;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image) || !isTinyFrame(image)) return undefined;
    if (!isPositiveInteger(width) || !isPositiveInteger(height) || width === 0 || height === 0) return undefined;
    const known = typeof duration === "number" && Number.isFinite(duration) && duration >= 0;
    return { image, width, height, ...(known ? { duration } : {}) };
}

/**
 * Reads what a message shares directly, checking that it is well formed.
 * @returns What it shares, or null if it is not a direct share message or is malformed.
 */
export function parseDirectShare(content: IContent | undefined): DirectShareInfo | null {
    if (content?.msgtype !== DIRECT_SHARE_MSGTYPE) return null;
    const info = content[DIRECT_SHARE_CONTENT_KEY] as Partial<DirectShareInfo> | undefined;
    if (!info || typeof info !== "object" || info.v !== 1) return null;
    if (typeof info.id !== "string" || info.id.length === 0 || info.id.length > 128) return null;
    if (typeof info.name !== "string" || info.name.length === 0 || info.name.length > 1024) return null;
    if (info.kind !== "file" && info.kind !== "folder") return null;
    if (!isPositiveInteger(info.size) || !isPositiveInteger(info.files) || info.files === 0) return null;
    if (info.kind === "file" && info.files !== 1) return null;
    if (typeof info.manifest !== "string" || info.manifest.length < 40 || info.manifest.length > 64) return null;
    if (typeof info.device_id !== "string" || info.device_id.length === 0) return null;
    const preview = info.kind === "file" ? parsePreview(info.preview) : undefined;
    return {
        v: 1,
        id: info.id,
        name: info.name,
        kind: info.kind,
        size: info.size,
        files: info.files,
        manifest: info.manifest,
        device_id: info.device_id,
        mimetype: typeof info.mimetype === "string" ? info.mimetype : undefined,
        ...(preview ? { preview } : {}),
    };
}

/** Bytes as a short English size, for the plain text other clients show; the app itself formats sizes per locale. */
export function plainSize(bytes: number): string {
    const units = ["bytes", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000;
        unit++;
    }
    return unit === 0 ? `${value} ${units[0]}` : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/**
 * The content of a message sharing files directly.
 * @param info - What it shares.
 */
export function makeDirectShareContent(info: DirectShareInfo): IContent {
    return {
        msgtype: DIRECT_SHARE_MSGTYPE,
        // What other Matrix clients show. It is not translated: it is read by whoever is in the room.
        body: `📦 ${info.name} (${plainSize(info.size)}) was shared directly from the sender's computer. Open Aether to download it.`,
        [DIRECT_SHARE_CONTENT_KEY]: info,
    };
}
