import { describe, expect, it } from "vitest";

import { OfferAge } from "./OfferAge";

const NOW = 1_800_000_000_000;

describe("OfferAge", () => {
    it("tells offers that waited from ones that just came", () => {
        const age = new OfferAge();
        expect(age.isStale("bob", NOW - 2_000, NOW)).toBe(false);
        expect(age.isStale("bob", NOW - 10 * 60_000, NOW)).toBe(true);
        // Bob hears this device is online and sends a new one.
        expect(age.isStale("bob", NOW - 1_000, NOW + 500)).toBe(false);
    });

    it("answers someone whose clock is behind, once their new offer looks just as old", () => {
        const age = new OfferAge();
        expect(age.isStale("bob", NOW - 90_000, NOW)).toBe(true);
        expect(age.isStale("bob", NOW + 800 - 90_000, NOW + 1_000)).toBe(false);
        // From then on their clock is known, and really old offers are still told apart.
        expect(age.isStale("bob", NOW + 60_000 - 90_000, NOW + 61_000)).toBe(false);
        expect(age.isStale("bob", NOW - 90_000 - 120_000, NOW)).toBe(true);
    });

    it("does not take several offers that waited together for a wrong clock", () => {
        const age = new OfferAge();
        for (const minutes of [30, 25, 20, 15, 10, 5]) {
            expect(age.isStale("bob", NOW - minutes * 60_000, NOW)).toBe(true);
        }
    });

    it("keeps each device's clock apart", () => {
        const age = new OfferAge();
        expect(age.isStale("bob", NOW - 90_000, NOW)).toBe(true);
        expect(age.isStale("caio", NOW - 90_000, NOW)).toBe(true);
    });
});
