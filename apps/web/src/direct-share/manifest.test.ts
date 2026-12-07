/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
    decodeManifest,
    encodeManifest,
    type Manifest,
    manifestDigest,
    pieceCount,
    pieceLength,
    pieceMatches,
    pieceSizeFor,
    sha256,
} from "./manifest";

const KiB = 1024;
const MiB = 1024 * KiB;

function manifestOf(files: Array<[string, number]>, pieceSize = 4, kind: "file" | "folder" = "folder"): Manifest {
    const size = files.reduce((total, [, s]) => total + s, 0);
    return {
        name: "ModPack",
        kind,
        pieceSize,
        files: files.map(([path, s]) => ({ path, size: s })),
        size,
        hashes: new Uint8Array(pieceCount(size, pieceSize) * 32).fill(7),
    };
}

describe("pieceSizeFor", () => {
    it("uses small pieces for small shares, and bigger ones as shares grow", () => {
        expect(pieceSizeFor(5 * MiB)).toBe(256 * KiB);
        expect(pieceSizeFor(1024 * MiB)).toBe(256 * KiB);
        expect(pieceSizeFor(10 * 1024 * MiB)).toBe(4 * MiB);
        expect(pieceSizeFor(1024 * 1024 * MiB)).toBe(16 * MiB);
    });

    it("keeps a gigabyte share to a few thousand pieces", () => {
        const size = 1_200_000_000;
        expect(pieceCount(size, pieceSizeFor(size))).toBeLessThanOrEqual(8192);
    });
});

describe("manifest encoding", () => {
    it("round-trips", () => {
        const manifest = manifestOf([
            ["mods/a.jar", 5],
            ["config/b.cfg", 0],
            ["options.txt", 4],
        ]);
        expect(decodeManifest(encodeManifest(manifest))).toEqual(manifest);
    });

    it("refuses paths that would leave the download's folder", () => {
        for (const path of ["../evil", "mods/../../evil", "/etc/passwd", "a//b", "a\\b"]) {
            const bytes = encodeManifest(manifestOf([[path, 4]]));
            expect(() => decodeManifest(bytes)).toThrow();
        }
    });

    it("refuses hashes that do not cover the files", () => {
        const manifest = manifestOf([["a", 9]]);
        manifest.hashes = manifest.hashes.slice(32);
        expect(() => decodeManifest(encodeManifest(manifest))).toThrow("do not match");
    });

    it("refuses a single file share with several files", () => {
        const manifest = manifestOf(
            [
                ["a", 1],
                ["b", 1],
            ],
            4,
            "file",
        );
        expect(() => decodeManifest(encodeManifest(manifest))).toThrow();
    });

    it("gives each manifest its own digest", async () => {
        const a = await manifestDigest(encodeManifest(manifestOf([["a", 4]])));
        const b = await manifestDigest(encodeManifest(manifestOf([["b", 4]])));
        expect(a).toHaveLength(44);
        expect(a).not.toBe(b);
    });
});

describe("pieces", () => {
    it("knows the last piece is shorter", () => {
        const manifest = manifestOf([["a", 10]]);
        expect(pieceCount(10, 4)).toBe(3);
        expect(pieceLength(manifest, 0)).toBe(4);
        expect(pieceLength(manifest, 2)).toBe(2);
    });

    it("checks a piece against its hash", async () => {
        const piece = new TextEncoder().encode("abcd");
        const manifest = manifestOf([["a", 4]]);
        manifest.hashes = await sha256(piece);
        expect(await pieceMatches(manifest, 0, piece)).toBe(true);
        expect(await pieceMatches(manifest, 0, new TextEncoder().encode("abce"))).toBe(false);
        expect(await pieceMatches(manifest, 1, piece)).toBe(false);
    });
});
