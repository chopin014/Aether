/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { encodeBase64 } from "matrix-js-sdk/src/matrix";

/** One file of a share, by its path inside the share ("/" between folders) and its size in bytes. */
export interface ManifestFile {
    path: string;
    size: number;
}

/**
 * Everything needed to download a share and check every byte of it: its files, and the SHA-256 of each piece. A
 * share's files are treated as one run of bytes, in order, cut into pieces of equal size (the last may be shorter).
 *
 * The manifest itself travels between peers; the share's message holds its SHA-256, so a peer cannot change it.
 */
export interface Manifest {
    name: string;
    kind: "file" | "folder";
    pieceSize: number;
    files: ManifestFile[];
    /** The sum of the files' sizes. */
    size: number;
    /** The SHA-256 of each piece, one after another. */
    hashes: Uint8Array;
}

const MIN_PIECE_SIZE = 256 * 1024;
const MAX_PIECE_SIZE = 16 * 1024 * 1024;
/** Pieces a share is cut into at most, unless that would make pieces bigger than {@link MAX_PIECE_SIZE}. */
const TARGET_PIECES = 4096;
const MAX_FILES = 100_000;
/** Where the manifest's description ends and the hashes start. */
const SEPARATOR = 0x0a;

/**
 * The piece size for a share: small enough that downloads spread well between peers and resume close to where they
 * stopped, big enough that a large share does not have too many pieces to track.
 */
export function pieceSizeFor(size: number): number {
    let pieceSize = MIN_PIECE_SIZE;
    while (pieceSize < MAX_PIECE_SIZE && pieceSize * TARGET_PIECES < size) pieceSize *= 2;
    return pieceSize;
}

export function pieceCount(size: number, pieceSize: number): number {
    return Math.ceil(size / pieceSize);
}

/** The bytes of a manifest: its description as JSON, a newline, then the hashes. */
export function encodeManifest(manifest: Manifest): Uint8Array {
    const description = new TextEncoder().encode(
        JSON.stringify({
            v: 1,
            name: manifest.name,
            kind: manifest.kind,
            piece_size: manifest.pieceSize,
            files: manifest.files.map((file) => [file.path, file.size]),
        }),
    );
    const bytes = new Uint8Array(description.length + 1 + manifest.hashes.length);
    bytes.set(description);
    bytes[description.length] = SEPARATOR;
    bytes.set(manifest.hashes, description.length + 1);
    return bytes;
}

/** Whether a path inside a share is one a download may create: no empty names, and nothing like "..". */
function isSafePath(path: string): boolean {
    if (path.length === 0 || path.length > 4096 || path.includes("\\") || path.includes("\0")) return false;
    return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/**
 * Reads a manifest another peer sent, checking it is well formed.
 * @throws If it is not.
 */
export function decodeManifest(bytes: Uint8Array): Manifest {
    const end = bytes.indexOf(SEPARATOR);
    if (end < 0) throw new Error("Manifest has no description");
    const description = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)));
    const { v, name, kind, piece_size: pieceSize, files } = description ?? {};
    if (v !== 1) throw new Error("Unknown manifest version");
    if (typeof name !== "string" || name.length === 0 || !isSafePath(name) || name.includes("/")) {
        throw new Error("Bad manifest name");
    }
    if (kind !== "file" && kind !== "folder") throw new Error("Bad manifest kind");
    if (
        !Number.isSafeInteger(pieceSize) ||
        pieceSize < 1 ||
        pieceSize > MAX_PIECE_SIZE ||
        !Array.isArray(files) ||
        files.length === 0 ||
        files.length > MAX_FILES ||
        (kind === "file" && files.length !== 1)
    ) {
        throw new Error("Bad manifest layout");
    }
    const parsed: ManifestFile[] = files.map((entry: unknown) => {
        if (!Array.isArray(entry) || entry.length !== 2) throw new Error("Bad manifest file");
        const [path, size] = entry;
        if (typeof path !== "string" || !isSafePath(path) || !Number.isSafeInteger(size) || size < 0) {
            throw new Error("Bad manifest file");
        }
        return { path, size };
    });
    const hashes = bytes.slice(end + 1);
    const size = parsed.reduce((total, file) => total + file.size, 0);
    if (hashes.length !== pieceCount(size, pieceSize) * 32) throw new Error("Manifest hashes do not match its size");
    return { name, kind, pieceSize, files: parsed, size, hashes };
}

/** The SHA-256 of some bytes. */
export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

/** The base64 SHA-256 of a manifest's bytes, as a share's message holds it. */
export async function manifestDigest(bytes: Uint8Array): Promise<string> {
    return encodeBase64(await sha256(bytes));
}

/** Whether a piece's bytes match their hash in the manifest. */
export async function pieceMatches(manifest: Manifest, index: number, bytes: Uint8Array): Promise<boolean> {
    const digest = await sha256(bytes);
    const expected = manifest.hashes.subarray(index * 32, index * 32 + 32);
    if (expected.length !== 32) return false;
    let difference = 0;
    for (let i = 0; i < 32; i++) difference |= digest[i] ^ expected[i];
    return difference === 0;
}

/** The size of a piece; the last one may be shorter than the rest. */
export function pieceLength(manifest: Manifest, index: number): number {
    return Math.min(manifest.pieceSize, manifest.size - index * manifest.pieceSize);
}
