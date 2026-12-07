/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * The messages two peers exchange over their data channel, each a binary frame starting with its type. Both peers
 * speak the same protocol, so each can download from the other: someone still downloading shares the pieces they
 * already have.
 */
export type Frame =
    /** The first message each side sends: which share, and whether the sender is in a call (see `calm`). */
    | { type: "hello"; share: string; calm: boolean }
    /** Which pieces the sender has, as a {@link PieceSet}'s bytes. */
    | { type: "pieces"; bits: Uint8Array }
    | { type: "manifest-request" }
    /** Part of the manifest, which may be bigger than one message. */
    | { type: "manifest"; total: number; offset: number; data: Uint8Array }
    | { type: "request"; piece: number }
    /** Part of a piece. */
    | { type: "piece"; piece: number; offset: number; data: Uint8Array }
    | { type: "cancel"; piece: number }
    /** The sender now has this piece too. */
    | { type: "have"; piece: number }
    /** The sender cannot send this piece after all. */
    | { type: "reject"; piece: number }
    | { type: "ping"; time: number }
    | { type: "pong"; time: number }
    /**
     * Whether the sender is in a call: when one of the two is, the uploads between them leave more room for the call
     * (see `Pacer`).
     */
    | { type: "calm"; on: boolean }
    /** The sender stopped sharing, or the files changed on its disk. */
    | { type: "gone"; reason: "stopped" | "changed" };

/** Room left in each message for a frame's own fields, which take 9 bytes at most. */
export const FRAME_HEADER = 16;

/**
 * The most bytes of data one frame carries when the other side has not said it accepts more: well under what every
 * WebRTC implementation accepts in one message.
 */
export const MAX_FRAME_DATA = 64 * 1024 - FRAME_HEADER;

const TYPES = [
    "hello",
    "pieces",
    "manifest-request",
    "manifest",
    "request",
    "piece",
    "cancel",
    "have",
    "reject",
    "ping",
    "pong",
    "calm",
    "gone",
] as const;

function codeOf(type: Frame["type"]): number {
    return TYPES.indexOf(type) + 1;
}

function withHeader(type: Frame["type"], size: number): { bytes: Uint8Array; view: DataView } {
    const bytes = new Uint8Array(1 + size);
    bytes[0] = codeOf(type);
    return { bytes, view: new DataView(bytes.buffer) };
}

export function encodeFrame(frame: Frame): Uint8Array {
    switch (frame.type) {
        case "hello":
        case "gone": {
            const json = new TextEncoder().encode(
                JSON.stringify(
                    frame.type === "hello" ? { share: frame.share, calm: frame.calm } : { reason: frame.reason },
                ),
            );
            const { bytes } = withHeader(frame.type, json.length);
            bytes.set(json, 1);
            return bytes;
        }
        case "pieces": {
            const { bytes } = withHeader(frame.type, frame.bits.length);
            bytes.set(frame.bits, 1);
            return bytes;
        }
        case "manifest-request":
            return withHeader(frame.type, 0).bytes;
        case "manifest": {
            const { bytes, view } = withHeader(frame.type, 8 + frame.data.length);
            view.setUint32(1, frame.total);
            view.setUint32(5, frame.offset);
            bytes.set(frame.data, 9);
            return bytes;
        }
        case "piece": {
            const { bytes, view } = withHeader(frame.type, 8 + frame.data.length);
            view.setUint32(1, frame.piece);
            view.setUint32(5, frame.offset);
            bytes.set(frame.data, 9);
            return bytes;
        }
        case "request":
        case "cancel":
        case "have":
        case "reject": {
            const { bytes, view } = withHeader(frame.type, 4);
            view.setUint32(1, frame.piece);
            return bytes;
        }
        case "ping":
        case "pong": {
            const { bytes, view } = withHeader(frame.type, 8);
            view.setFloat64(1, frame.time);
            return bytes;
        }
        case "calm": {
            const { bytes } = withHeader(frame.type, 1);
            bytes[1] = frame.on ? 1 : 0;
            return bytes;
        }
    }
}

/**
 * Reads a frame from the other peer.
 * @returns The frame, or null if it is malformed or of a type this version does not know.
 */
export function decodeFrame(data: ArrayBuffer | Uint8Array): Frame | null {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (bytes.length === 0) return null;
    const type = TYPES[bytes[0] - 1];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    try {
        switch (type) {
            case "hello": {
                const { share, calm } = JSON.parse(new TextDecoder().decode(bytes.subarray(1)));
                return typeof share === "string" ? { type, share, calm: calm === true } : null;
            }
            case "gone": {
                const { reason } = JSON.parse(new TextDecoder().decode(bytes.subarray(1)));
                return { type, reason: reason === "changed" ? "changed" : "stopped" };
            }
            case "pieces":
                return { type, bits: bytes.slice(1) };
            case "manifest-request":
                return { type };
            case "manifest":
                if (bytes.length < 9) return null;
                return { type, total: view.getUint32(1), offset: view.getUint32(5), data: bytes.subarray(9) };
            case "piece":
                if (bytes.length < 9) return null;
                return { type, piece: view.getUint32(1), offset: view.getUint32(5), data: bytes.subarray(9) };
            case "request":
            case "cancel":
            case "have":
            case "reject":
                if (bytes.length < 5) return null;
                return { type, piece: view.getUint32(1) };
            case "ping":
            case "pong":
                if (bytes.length < 9) return null;
                return { type, time: view.getFloat64(1) };
            case "calm":
                if (bytes.length < 2) return null;
                return { type, on: bytes[1] === 1 };
            default:
                return null;
        }
    } catch {
        return null;
    }
}
