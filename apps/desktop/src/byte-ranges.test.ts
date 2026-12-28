import { describe, expect, it } from "vitest";

import { ByteRanges } from "./byte-ranges.js";

describe("ByteRanges", () => {
    it("joins what touches or overlaps, in any order", () => {
        const ranges = new ByteRanges();
        ranges.add(20, 30);
        ranges.add(0, 10);
        expect(ranges.lengthFrom(0)).toBe(10);
        expect(ranges.lengthFrom(9)).toBe(1);
        expect(ranges.lengthFrom(10)).toBe(0);
        ranges.add(10, 20);
        expect(ranges.lengthFrom(5)).toBe(25);
        ranges.add(25, 40);
        ranges.add(5, 5);
        expect(ranges.lengthFrom(0)).toBe(40);
        expect(ranges.lengthFrom(40)).toBe(0);
    });

    it("takes out a part, which leaves what is around it", () => {
        const ranges = new ByteRanges();
        ranges.add(0, 100);
        ranges.remove(40, 60);
        expect(ranges.lengthFrom(0)).toBe(40);
        expect(ranges.lengthFrom(40)).toBe(0);
        expect(ranges.lengthFrom(60)).toBe(40);
        ranges.remove(0, 100);
        expect(ranges.lengthFrom(0)).toBe(0);
    });
});
