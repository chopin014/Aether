import type { RemotePlayCursorShape, RemotePlayCursorStatus } from "shared-types";
import { decodeBase64, encodeUnpaddedBase64 } from "matrix-js-sdk/src/matrix";
import type { RemotePlayPadType, RemotePlayPermissions } from "shared-types";

import { GRANT_ID_BYTES, GRANT_SECRET_BYTES } from "./RemotePlayChannel";
import { MAX_SDP_LENGTH } from "./RemotePlayStream";

/**
 * Remote play's messages, apart from the controller packets themselves (see `RemotePlayChannel`).
 *
 * - The host announces open seats to everyone in the call on the call's encrypted data channel. An announcement only
 *   decides what guests are offered; it gives nobody any authority.
 * - Requests, grants and everything else that changes who controls what are Olm-encrypted to-device messages
 *   between two devices. Olm proves which device sent each one, so a grant can name exactly one device of one person
 *   and carry that device a secret nobody else learns. They travel through the call's media room when the device is
 *   there and through the homeserver as well; each carries an id so the second copy is ignored.
 */

/** The to-device event type of every control message. */
export const REMOTE_PLAY_EVENT = "io.aether.remote_play";
/** The type of a host's announcement on the call's data channel. */
export const REMOTE_PLAY_OFFER = "io.aether.remote_play.offer";
export const PROTOCOL_VERSION = 1;

/** Seats are numbered as players: the host plays as player 1, guests take the next free seat. */
export const HOST_SEAT = 1;
export const MAX_SEAT = 4;
/** A control message older than this, by the sender's clock, is ignored: it may describe a session long gone. */
export const CONTROL_MAX_AGE_MS = 60_000;
/** Hosts repeat their announcement this often, so late joiners and lost packets catch up. */
export const OFFER_INTERVAL_MS = 4_000;
/** A guest stops offering a host's seats when no announcement came for this long. */
export const OFFER_EXPIRY_MS = 3 * OFFER_INTERVAL_MS + 1_000;
/** The call data transport drops larger announcements. */
export const MAX_OFFER_BYTES = 4096;

/** Returns whether the value fits after JSON escaping, before Olm and transport overhead. */
export function fitsClipboard(text: string): boolean {
    return text.length <= 16_384 && encoder.encode(JSON.stringify(text)).byteLength <= 16_384 + 2;
}

/** Grants start at revision zero. The host increments it on every permission change. */
export const defaultPermissions = (control = false): RemotePlayPermissions => ({
    controller: true,
    keyboard: control,
    mouse: control,
    clipboard: false,
});

function parsePermissions(value: unknown): RemotePlayPermissions | null {
    if (!value || typeof value !== "object") return null;
    const { controller, keyboard, mouse, clipboard } = value as Record<string, unknown>;
    if (
        typeof controller !== "boolean" ||
        typeof keyboard !== "boolean" ||
        typeof mouse !== "boolean" ||
        typeof clipboard !== "boolean"
    )
        return null;
    return { controller, keyboard, mouse, clipboard };
}

const isRevision = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

const MAX_ID = 64;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Why a host refused a request. */
export type DenyReason = "declined" | "full" | "closed" | "unsupported";
const DENY_REASONS: readonly DenyReason[] = ["declined", "full", "closed", "unsupported"];

/** Why a grant ended. Reclaimed: the host took back control of their computer, say with the stop key. */
export type EndReason = "removed" | "stopped" | "left" | "lost" | "reclaimed";
const END_REASONS: readonly EndReason[] = ["removed", "stopped", "left", "lost", "reclaimed"];

interface Base {
    /** Unique per message, to ignore the second copy of a message sent two ways. */
    readonly id: string;
    /** The sender's clock when sent. */
    readonly ts: number;
    /** The room of the call. */
    readonly room_id: string;
    /** The host's play session, from its announcement. A new share starts a new session. */
    readonly session: string;
}

/** Guest to host: "let me play", or with `control`, "let me use your keyboard and mouse" too. */
export interface RequestMessage extends Base {
    readonly op: "request";
    readonly request_id: string;
    /** The controller to present to the game. Older peers use the default Xbox controller. */
    readonly pad_type?: RemotePlayPadType;
    /** Whether the guest asks for control of the host's keyboard and mouse. Hosts that predate it ignore it. */
    readonly control: boolean;
    readonly granular?: boolean;
}

/** Guest to host: never mind the request. */
export interface CancelMessage extends Base {
    readonly op: "cancel";
    readonly request_id: string;
}

/** Host to guest: a seat, and the secret that seals this guest's controller packets. */
export interface GrantMessage extends Base {
    readonly op: "grant";
    readonly request_id: string;
    /** Which controller the host will open, so the guest can send its extra buttons. */
    readonly pad_type?: RemotePlayPadType;
    /** Unpadded base64 of {@link GRANT_ID_BYTES} random bytes. */
    readonly grant_id: string;
    /** Unpadded base64 of {@link GRANT_SECRET_BYTES} random bytes. Only ever sent Olm encrypted, to one device. */
    readonly secret: string;
    readonly seat: number;
    /** Whether the guest may use the host's keyboard and mouse too, not just a controller. */
    readonly control: boolean;
    readonly permissions?: RemotePlayPermissions;
}

/** Host to guest: the current permissions for an existing seat. */
export interface PermissionsMessage extends Base {
    readonly op: "permissions";
    readonly grant_id: string;
    readonly revision: number;
    readonly permissions: RemotePlayPermissions;
}

/** Between the host and the granted device, with a sequence local to the sending side. */
export interface ClipboardMessage extends Base {
    readonly op: "clipboard";
    readonly grant_id: string;
    readonly revision: number;
    readonly sequence: number;
    readonly text: string;
}

/** Host to guest: the request was refused. */
export interface DenyMessage extends Base {
    readonly op: "deny";
    readonly request_id: string;
    readonly reason: DenyReason;
}

/** Host to guest: the grant is over. */
export interface RevokeMessage extends Base {
    readonly op: "revoke";
    readonly grant_id: string;
    readonly reason: EndReason;
}

/** Guest to host: the guest stopped playing. */
export interface LeaveMessage extends Base {
    readonly op: "leave";
    readonly grant_id: string;
}

/**
 * Between a host and a granted guest: the description of a direct connection for the game (see `RemotePlayStream`).
 * The host offers, the guest answers. Devices that predate it ignore it, and the game goes through the call instead.
 */
export interface StreamMessage extends Base {
    readonly op: "stream";
    readonly grant_id: string;
    readonly sdp_type: "offer" | "answer";
    readonly sdp: string;
    /**
     * An offer that finds a new network route for the connection already made, after the old one dropped; the picture,
     * sound and input carry on over it. Without it, an offer replaces the connection.
     */
    readonly restart?: boolean;
}

/** Cursor state on either transport. Shapes can be referenced after their first delivery. */
export interface CursorUpdate {
    readonly revision: number;
    readonly status: RemotePlayCursorStatus;
    readonly hash?: string;
    readonly shape?: RemotePlayCursorShape;
}

interface CursorMessage extends Base {
    readonly op: "cursor";
    readonly grant_id: string;
    readonly cursor: CursorUpdate;
}

const CURSOR_HASH = /^[a-f0-9]{64}$/;
const CURSOR_PNG = /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/;

/** Bounds cursor data before it can be cached or displayed, for both RTC and Olm. */
export function parseCursorUpdate(value: unknown): CursorUpdate | null {
    if (!value || typeof value !== "object") return null;
    const { revision, status, hash, shape } = value as Partial<CursorUpdate>;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return null;
    if (status !== "visible" && status !== "hidden" && status !== "wayland" && status !== "unavailable") return null;
    if (hash !== undefined && (typeof hash !== "string" || !CURSOR_HASH.test(hash))) return null;
    if (shape !== undefined) {
        if (!shape || shape.hash !== hash || hash === undefined || typeof shape.png !== "string") return null;
        if (shape.png.length < 32 || shape.png.length > 24_000 || !CURSOR_PNG.test(shape.png)) return null;
        // Check the PNG header before the browser sees it, so decoding yields at most a cursor-sized image.
        const header = decodeBase64(shape.png.slice(0, 32));
        if (header.length !== 24) return null;
        const dimensions = new DataView(header.buffer, header.byteOffset, header.byteLength);
        if (dimensions.getUint32(8) !== 13 || dimensions.getUint32(12) !== 0x49484452) return null;
        const width = dimensions.getUint32(16);
        const height = dimensions.getUint32(20);
        if (!width || !height || width > 64 || height > 64) return null;
        if (!Number.isInteger(shape.x) || shape.x < 0 || shape.x >= width) return null;
        if (!Number.isInteger(shape.y) || shape.y < 0 || shape.y >= height) return null;
    }
    return { revision, status, hash, shape };
}

export type ControlMessage =
    | RequestMessage
    | CancelMessage
    | GrantMessage
    | DenyMessage
    | RevokeMessage
    | LeaveMessage
    | StreamMessage
    | PermissionsMessage
    | ClipboardMessage
    | CursorMessage;

/** A player in a host's announcement. */
export interface OfferPlayer {
    readonly seat: number;
    readonly user_id: string;
    readonly device_id: string;
}

/** A host's announcement, repeated every {@link OFFER_INTERVAL_MS} while it shares a game. */
export interface OfferMessage {
    readonly type: typeof REMOTE_PLAY_OFFER;
    readonly v: number;
    readonly session: string;
    /** Whether the host takes requests right now. */
    readonly open: boolean;
    /** How many seats there are, counting the host's. */
    readonly seats: number;
    readonly players: readonly OfferPlayer[];
    /** Whether the host can give someone control of their keyboard and mouse now: nobody has it, and they could. */
    readonly control: boolean;
}

/** A random id for sessions, requests and messages. */
export function randomId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return encodeUnpaddedBase64(bytes).replaceAll("+", "-").replaceAll("/", "_");
}

/** Random bytes as unpadded base64, for grant ids and secrets. */
export function randomBase64(length: number): string {
    return encodeUnpaddedBase64(crypto.getRandomValues(new Uint8Array(length)));
}

/** Decodes base64 of an exact length, or returns null. */
export function decodeExact(value: unknown, length: number): Uint8Array | null {
    if (typeof value !== "string" || value.length > 4 * Math.ceil(length / 3) + 2) return null;
    try {
        const bytes = decodeBase64(value);
        return bytes.byteLength === length ? bytes : null;
    } catch {
        return null;
    }
}

const isId = (value: unknown): value is string => typeof value === "string" && ID_PATTERN.test(value);
const isSeat = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value > HOST_SEAT && value <= MAX_SEAT;

/**
 * Validates a control message's content, as decrypted. Returns null for anything malformed, of another version, or
 * too old by {@link CONTROL_MAX_AGE_MS}. `now` is this device's clock: a clock far ahead of the sender's only makes
 * messages look older, so a large skew errs on the side of ignoring them.
 */
export function parseControl(content: unknown, now = Date.now()): ControlMessage | null {
    if (!content || typeof content !== "object") return null;
    const raw = content as Record<string, unknown>;
    if (raw.v !== PROTOCOL_VERSION || !isId(raw.id) || !isId(raw.session)) return null;
    if (typeof raw.room_id !== "string" || raw.room_id.length === 0 || raw.room_id.length > 255) return null;
    if (typeof raw.ts !== "number" || !Number.isFinite(raw.ts) || Math.abs(now - raw.ts) > CONTROL_MAX_AGE_MS) {
        return null;
    }
    const base = { id: raw.id, ts: raw.ts, room_id: raw.room_id, session: raw.session };
    const padType: Pick<RequestMessage, "pad_type"> =
        raw.pad_type === "dualshock4" || raw.pad_type === "xbox360" ? { pad_type: raw.pad_type } : {};
    switch (raw.op) {
        case "request":
            return isId(raw.request_id)
                ? {
                      ...base,
                      ...padType,
                      op: "request",
                      request_id: raw.request_id,
                      control: raw.control === true,
                      ...(raw.granular === true && { granular: true }),
                  }
                : null;
        case "cancel":
            return isId(raw.request_id) ? { ...base, op: "cancel", request_id: raw.request_id } : null;
        case "grant": {
            if (!isId(raw.request_id) || !isSeat(raw.seat)) return null;
            if (!decodeExact(raw.grant_id, GRANT_ID_BYTES) || !decodeExact(raw.secret, GRANT_SECRET_BYTES)) return null;
            const permissions = parsePermissions(raw.permissions);
            if (raw.permissions !== undefined && !permissions) return null;
            return {
                ...base,
                ...padType,
                op: "grant",
                request_id: raw.request_id,
                grant_id: raw.grant_id as string,
                secret: raw.secret as string,
                seat: raw.seat,
                control: raw.control === true,
                ...(permissions && { permissions }),
            };
        }
        case "permissions": {
            const permissions = parsePermissions(raw.permissions);
            if (
                !permissions ||
                !isRevision(raw.revision) ||
                !raw.revision ||
                !decodeExact(raw.grant_id, GRANT_ID_BYTES)
            )
                return null;
            return {
                ...base,
                op: "permissions",
                grant_id: raw.grant_id as string,
                revision: raw.revision,
                permissions,
            };
        }
        case "clipboard":
            if (
                !decodeExact(raw.grant_id, GRANT_ID_BYTES) ||
                !isRevision(raw.revision) ||
                !isRevision(raw.sequence) ||
                !raw.sequence ||
                typeof raw.text !== "string" ||
                !fitsClipboard(raw.text)
            ) {
                return null;
            }
            return {
                ...base,
                op: "clipboard",
                grant_id: raw.grant_id as string,
                revision: raw.revision,
                sequence: raw.sequence,
                text: raw.text,
            };
        case "deny":
            if (!isId(raw.request_id) || !DENY_REASONS.includes(raw.reason as DenyReason)) return null;
            return { ...base, op: "deny", request_id: raw.request_id, reason: raw.reason as DenyReason };
        case "revoke":
            if (!decodeExact(raw.grant_id, GRANT_ID_BYTES) || !END_REASONS.includes(raw.reason as EndReason)) {
                return null;
            }
            return { ...base, op: "revoke", grant_id: raw.grant_id as string, reason: raw.reason as EndReason };
        case "leave":
            if (!decodeExact(raw.grant_id, GRANT_ID_BYTES)) return null;
            return { ...base, op: "leave", grant_id: raw.grant_id as string };
        case "cursor": {
            if (!decodeExact(raw.grant_id, GRANT_ID_BYTES)) return null;
            const cursor = parseCursorUpdate(raw.cursor);
            return cursor ? { ...base, op: "cursor", grant_id: raw.grant_id as string, cursor } : null;
        }
        case "stream":
            if (!decodeExact(raw.grant_id, GRANT_ID_BYTES)) return null;
            if (raw.sdp_type !== "offer" && raw.sdp_type !== "answer") return null;
            if (typeof raw.sdp !== "string" || raw.sdp.length === 0 || raw.sdp.length > MAX_SDP_LENGTH) return null;
            return {
                ...base,
                op: "stream",
                grant_id: raw.grant_id as string,
                sdp_type: raw.sdp_type,
                sdp: raw.sdp,
                ...(raw.restart === true && raw.sdp_type === "offer" ? { restart: true } : {}),
            };
        default:
            return null;
    }
}

/** Distributes `Omit` over a union, so each message keeps its own fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Makes a message's `control` flag optional to send: leaving it out means false, as for senders that predate it. */
type ControlOptional<T> = T extends { control: boolean } ? Omit<T, "control"> & { readonly control?: boolean } : T;

/** What a sender fills in; {@link controlContent} adds the rest. */
export type ControlBody = ControlOptional<DistributiveOmit<ControlMessage, "id" | "ts" | "room_id">>;

/** The to-device content of a message: the body plus version, id, time and room. */
export function controlContent(roomId: string, body: ControlBody, now = Date.now()): Record<string, unknown> {
    return { ...body, v: PROTOCOL_VERSION, id: randomId(), ts: now, room_id: roomId };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeOffer(offer: ControlOptional<Omit<OfferMessage, "type" | "v">>): Uint8Array {
    return encoder.encode(JSON.stringify({ ...offer, type: REMOTE_PLAY_OFFER, v: PROTOCOL_VERSION }));
}

/** Parses an announcement, or returns null for anything else on the data channel. */
export function parseOffer(payload: Uint8Array): OfferMessage | null {
    if (payload.byteLength > MAX_OFFER_BYTES) return null;
    let raw: Record<string, unknown>;
    try {
        raw = JSON.parse(decoder.decode(payload));
    } catch {
        return null;
    }
    if (!raw || typeof raw !== "object" || raw.type !== REMOTE_PLAY_OFFER || raw.v !== PROTOCOL_VERSION) return null;
    if (!isId(raw.session) || typeof raw.open !== "boolean") return null;
    if (typeof raw.seats !== "number" || !Number.isInteger(raw.seats) || raw.seats < 2 || raw.seats > MAX_SEAT) {
        return null;
    }
    if (!Array.isArray(raw.players) || raw.players.length > MAX_SEAT) return null;
    const players: OfferPlayer[] = [];
    for (const player of raw.players as unknown[]) {
        const entry = player as Record<string, unknown> | null;
        if (!entry || !isSeat(entry.seat) || entry.seat > raw.seats) return null;
        if (typeof entry.user_id !== "string" || entry.user_id.length > 255) return null;
        if (typeof entry.device_id !== "string" || entry.device_id.length > MAX_ID * 4) return null;
        if (players.some((p) => p.seat === entry.seat)) return null;
        players.push({ seat: entry.seat, user_id: entry.user_id, device_id: entry.device_id });
    }
    return {
        type: REMOTE_PLAY_OFFER,
        v: PROTOCOL_VERSION,
        session: raw.session,
        open: raw.open,
        seats: raw.seats,
        players,
        control: raw.control === true,
    };
}
