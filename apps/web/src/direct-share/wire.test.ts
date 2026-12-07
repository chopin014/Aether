/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { decodeFrame, encodeFrame, type Frame } from "./wire";
import { PieceSet } from "./PieceSet";

describe("frames", () => {
    const frames: Frame[] = [
        { type: "hello", share: "abc", calm: true },
        { type: "pieces", bits: new Uint8Array([0b10100000, 1]) },
        { type: "manifest-request" },
        { type: "manifest", total: 100_000, offset: 65_520, data: new Uint8Array([1, 2, 3]) },
        { type: "request", piece: 4_000_000 },
        { type: "piece", piece: 3, offset: 131_040, data: new Uint8Array(1000).fill(9) },
        { type: "cancel", piece: 1 },
        { type: "have", piece: 2 },
        { type: "reject", piece: 5 },
        { type: "ping", time: 1234.5678 },
        { type: "pong", time: 1234.5678 },
        { type: "calm", on: false },
        { type: "gone", reason: "changed" },
    ];

    it.each(frames)("round-trips $type", (frame) => {
        expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
    });

    it("reads a frame from the middle of a buffer", () => {
        const encoded = encodeFrame({ type: "request", piece: 42 });
        const buffer = new Uint8Array(encoded.length + 3);
        buffer.set(encoded, 3);
        expect(decodeFrame(buffer.subarray(3))).toEqual({ type: "request", piece: 42 });
    });

    it("ignores malformed and unknown frames", () => {
        expect(decodeFrame(new Uint8Array([]))).toBeNull();
        expect(decodeFrame(new Uint8Array([200, 1]))).toBeNull();
        expect(decodeFrame(new Uint8Array([5, 1]))).toBeNull();
        expect(decodeFrame(new Uint8Array([1, 0x7b]))).toBeNull();
    });
});

describe("PieceSet", () => {
    it("counts pieces and survives a round trip", () => {
        const set = new PieceSet(10);
        expect(set.add(0)).toBe(true);
        expect(set.add(0)).toBe(false);
        set.add(9);
        set.add(10);
        expect(set.count).toBe(2);
        expect(set.has(9)).toBe(true);
        expect(set.has(10)).toBe(false);
        const copy = PieceSet.fromBase64(10, set.toBase64());
        expect(copy.has(0) && copy.has(9) && !copy.has(5)).toBe(true);
        expect(copy.count).toBe(2);
        set.delete(0);
        expect(set.count).toBe(1);
    });

    it("knows when it is complete", () => {
        expect(PieceSet.full(13).complete).toBe(true);
        expect(new PieceSet(0).complete).toBe(true);
        expect(new PieceSet(1).complete).toBe(false);
    });
});
