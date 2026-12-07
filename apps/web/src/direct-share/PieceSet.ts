/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { decodeBase64, encodeBase64 } from "matrix-js-sdk/src/matrix";

/** Which pieces of a share someone has, one bit per piece. */
export class PieceSet {
    private readonly bits: Uint8Array;
    private present = 0;

    public constructor(public readonly length: number) {
        this.bits = new Uint8Array(Math.ceil(length / 8));
    }

    /** A set with every piece. */
    public static full(length: number): PieceSet {
        const set = new PieceSet(length);
        for (let i = 0; i < length; i++) set.add(i);
        return set;
    }

    /** A set from {@link toBytes}; pieces past `length` are ignored. */
    public static fromBytes(length: number, bytes: Uint8Array): PieceSet {
        const set = new PieceSet(length);
        for (let i = 0; i < length; i++) {
            if ((bytes[i >> 3] ?? 0) & (0x80 >> (i & 7))) set.add(i);
        }
        return set;
    }

    public static fromBase64(length: number, encoded: string): PieceSet {
        return PieceSet.fromBytes(length, decodeBase64(encoded));
    }

    public has(index: number): boolean {
        return index >= 0 && index < this.length && (this.bits[index >> 3] & (0x80 >> (index & 7))) !== 0;
    }

    /** Adds a piece; returns whether it was missing. */
    public add(index: number): boolean {
        if (index < 0 || index >= this.length || this.has(index)) return false;
        this.bits[index >> 3] |= 0x80 >> (index & 7);
        this.present++;
        return true;
    }

    public delete(index: number): void {
        if (!this.has(index)) return;
        this.bits[index >> 3] &= ~(0x80 >> (index & 7));
        this.present--;
    }

    /** How many pieces are in the set. */
    public get count(): number {
        return this.present;
    }

    public get complete(): boolean {
        return this.present === this.length;
    }

    public toBytes(): Uint8Array {
        return this.bits.slice();
    }

    public toBase64(): string {
        return encodeBase64(this.bits);
    }
}
