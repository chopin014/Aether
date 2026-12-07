/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** The slowest an upload goes, so that it always moves. */
export const MIN_RATE = 64 * 1024;
const START_RATE = 2 * 1024 * 1024;
const MAX_RATE = 1024 * 1024 * 1024;
/**
 * How much extra delay an upload may add to the connection before it slows down, in milliseconds. A full upload link
 * queues packets: everything else on the same connection, a call above all, then waits behind them.
 */
export const TARGET_DELAY_MS = 120;
/** The same while one of the two people is in a call: little enough that the call's audio stays smooth. */
export const CALM_TARGET_DELAY_MS = 25;
/** How long the lowest round trip is remembered as the connection's delay with nothing queued. */
const BASE_WINDOW_MS = 60_000;
const BASE_BUCKET_MS = 10_000;
/** The least time between two slow-downs, so that one burst of delay slows the upload once. */
const DECREASE_INTERVAL_MS = 250;

/**
 * Paces an upload so it uses the connection without filling its queues, like BitTorrent's LEDBAT: it measures the
 * round trip of small pings sent between pieces, and slows down as soon as the round trip grows above the lowest one
 * seen by more than a target delay, then speeds up again while it does not.
 */
export class Pacer {
    private bytesPerSecond = START_RATE;
    private calm = false;
    /** The lowest round trip in each recent bucket of time, oldest first. */
    private readonly baseBuckets: Array<{ start: number; min: number }> = [];
    private lastDecrease = 0;
    /** Until the first sign of a queue, the rate doubles with each ping, so a fast connection is used quickly. */
    private slowStart = true;
    /** Round trips over the target in a row: one alone is often the other app being busy for a moment. */
    private overTarget = 0;
    /** Tokens of the token bucket, in bytes, and when they were last counted. */
    private tokens = 0;
    private tokensAt = 0;
    /** Bytes sent recently, to avoid raising the rate far above what is actually sent. */
    private sentWindow: Array<{ at: number; bytes: number }> = [];

    /** The upload's current rate, in bytes per second. */
    public get rate(): number {
        return this.bytesPerSecond;
    }

    /** Whether one of the two people is in a call, which lowers the delay the upload may add. */
    public setCalm(calm: boolean): void {
        this.calm = calm;
    }

    public get targetDelay(): number {
        return this.calm ? CALM_TARGET_DELAY_MS : TARGET_DELAY_MS;
    }

    /** The lowest round trip seen recently, or undefined before the first. */
    public get baseRtt(): number | undefined {
        if (this.baseBuckets.length === 0) return undefined;
        return Math.min(...this.baseBuckets.map((bucket) => bucket.min));
    }

    /** What was sent in the last second, in bytes per second. */
    private sentRate(now: number): number {
        this.sentWindow = this.sentWindow.filter((entry) => now - entry.at < 1000);
        return this.sentWindow.reduce((total, entry) => total + entry.bytes, 0);
    }

    /**
     * Takes a round trip measurement into account.
     * @param rtt - The round trip of a ping, in milliseconds.
     * @param now - The current time, in milliseconds.
     */
    public onRtt(rtt: number, now: number): void {
        const last = this.baseBuckets[this.baseBuckets.length - 1];
        if (!last || now - last.start >= BASE_BUCKET_MS) {
            this.baseBuckets.push({ start: now, min: rtt });
            while (this.baseBuckets.length > 0 && now - this.baseBuckets[0].start > BASE_WINDOW_MS) {
                this.baseBuckets.shift();
            }
        } else {
            last.min = Math.min(last.min, rtt);
        }
        const queueing = rtt - this.baseRtt!;
        const target = this.targetDelay;
        if (queueing > target) {
            this.overTarget++;
            if (this.slowStart && this.overTarget < 2) return;
            this.slowStart = false;
            if (now - this.lastDecrease < DECREASE_INTERVAL_MS) return;
            this.lastDecrease = now;
            // Far over the target, slow down hard; a little over, gently.
            const factor = queueing > 2 * target ? 0.6 : 0.85;
            this.bytesPerSecond = Math.max(MIN_RATE, this.bytesPerSecond * factor);
        } else {
            this.overTarget = 0;
            // Speed up quickly while far below the target, slowly near it. Without this upload using what it is given
            // (the other peer asks for few pieces, or the disk is slow), the rate does not run far ahead of it.
            const room = 1 - queueing / target;
            const raised =
                this.slowStart && queueing < target / 2
                    ? this.bytesPerSecond * 2
                    : this.bytesPerSecond * (1 + 0.15 * room) + 32 * 1024 * room;
            const ceiling = Math.max(START_RATE, 2 * this.sentRate(now));
            this.bytesPerSecond = Math.min(MAX_RATE, Math.max(this.bytesPerSecond, Math.min(raised, ceiling)));
        }
    }

    /**
     * How long to wait before sending some bytes, keeping to the rate.
     * @param bytes - The size of what is about to be sent.
     * @param now - The current time, in milliseconds.
     * @returns The wait in milliseconds; 0 means send now. When it returns 0 the bytes count as sent.
     */
    public delayFor(bytes: number, now: number): number {
        // Short bursts are allowed, up to 20 ms worth of the rate.
        const burst = Math.max(64 * 1024, this.bytesPerSecond * 0.02);
        this.tokens = Math.min(burst, this.tokens + ((now - this.tokensAt) * this.bytesPerSecond) / 1000);
        this.tokensAt = now;
        if (this.tokens >= Math.min(bytes, burst)) {
            this.tokens -= bytes;
            this.sentWindow.push({ at: now, bytes });
            return 0;
        }
        return Math.ceil(((Math.min(bytes, burst) - this.tokens) * 1000) / this.bytesPerSecond);
    }
}
