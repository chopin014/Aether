/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { CALM_TARGET_DELAY_MS, MIN_RATE, Pacer, TARGET_DELAY_MS } from "./Pacer";

/** Sends as fast as the pacer allows for a while, so it counts as using its rate. */
function sendFlat(pacer: Pacer, from: number, ms: number): void {
    for (let t = from; t < from + ms; t += 5) {
        while (pacer.delayFor(16 * 1024, t) === 0) {
            // keep sending
        }
    }
}

describe("Pacer", () => {
    it("speeds up while the connection adds no delay", () => {
        const pacer = new Pacer();
        const start = pacer.rate;
        for (let t = 0; t < 5000; t += 200) {
            sendFlat(pacer, t, 200);
            pacer.onRtt(40, t + 200);
        }
        expect(pacer.rate).toBeGreaterThan(start * 4);
    });

    it("slows down once the upload makes the round trip grow past the target", () => {
        const pacer = new Pacer();
        pacer.onRtt(40, 0);
        const before = pacer.rate;
        pacer.onRtt(40 + TARGET_DELAY_MS + 30, 1000);
        pacer.onRtt(40 + TARGET_DELAY_MS + 30, 1200);
        expect(pacer.rate).toBeLessThan(before);
    });

    it("does not leave its fast start for one slow round trip, as the other app may just have been busy", () => {
        const pacer = new Pacer();
        pacer.onRtt(40, 0);
        pacer.onRtt(40 + TARGET_DELAY_MS + 30, 200);
        sendFlat(pacer, 200, 1000);
        const before = pacer.rate;
        pacer.onRtt(40, 1200);
        expect(pacer.rate).toBeGreaterThan(before * 1.9);
    });

    it("leaves more room in a call", () => {
        const calm = new Pacer();
        calm.setCalm(true);
        const normal = new Pacer();
        for (const pacer of [calm, normal]) {
            pacer.onRtt(40, 0);
            // A queue that a normal upload accepts but that would make a call's audio late.
            pacer.onRtt(40 + CALM_TARGET_DELAY_MS + 20, 1000);
            pacer.onRtt(40 + CALM_TARGET_DELAY_MS + 20, 1200);
        }
        expect(calm.rate).toBeLessThan(normal.rate);
        expect(calm.targetDelay).toBe(CALM_TARGET_DELAY_MS);
    });

    it("doubles its rate at first, until it sees a queue", () => {
        const pacer = new Pacer();
        const start = pacer.rate;
        sendFlat(pacer, 0, 1000);
        pacer.onRtt(40, 1000);
        expect(pacer.rate).toBeGreaterThan(start * 1.9);
        pacer.onRtt(40 + TARGET_DELAY_MS + 1, 1200);
        pacer.onRtt(40 + TARGET_DELAY_MS + 1, 1250);
        const slowed = pacer.rate;
        sendFlat(pacer, 1200, 1000);
        pacer.onRtt(40, 2200);
        expect(pacer.rate).toBeLessThan(slowed * 1.2);
    });

    it("never stops completely", () => {
        const pacer = new Pacer();
        pacer.onRtt(40, 0);
        for (let t = 1000; t < 60_000; t += 300) pacer.onRtt(2000, t);
        expect(pacer.rate).toBe(MIN_RATE);
    });

    it("does not count one slow burst as many", () => {
        const pacer = new Pacer();
        pacer.onRtt(40, 0);
        pacer.onRtt(400, 1000);
        pacer.onRtt(400, 1005);
        const after = pacer.rate;
        pacer.onRtt(400, 1010);
        expect(pacer.rate).toBe(after);
    });

    it("keeps to its rate", () => {
        const pacer = new Pacer();
        let sent = 0;
        for (let t = 0; t < 1000; t++) {
            while (pacer.delayFor(1024, t) === 0) sent += 1024;
        }
        // About one second of the starting rate, plus one burst.
        expect(sent).toBeGreaterThan(pacer.rate * 0.9);
        expect(sent).toBeLessThan(pacer.rate * 1.1);
    });

    it("forgets the lowest round trip after a while, as routes change", () => {
        const pacer = new Pacer();
        pacer.onRtt(20, 0);
        expect(pacer.baseRtt).toBe(20);
        for (let t = 10_000; t <= 80_000; t += 10_000) pacer.onRtt(60, t);
        expect(pacer.baseRtt).toBe(60);
    });
});
