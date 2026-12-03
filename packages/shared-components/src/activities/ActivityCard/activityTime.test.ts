/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { formatActivityAgo, formatActivityClock, formatActivityGap } from "./activityTime";

// Echoes the key and count so the thresholds can be tested without translations.
const i18n = {
    translate: ((key: string, vars?: { count?: number }) => `${key.split("|").pop()}:${vars?.count}`) as never,
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("activityTime", () => {
    it("formats a clock like Discord", () => {
        expect(formatActivityClock(5 * SECOND)).toBe("0:05");
        expect(formatActivityClock(26 * MINUTE + 57 * SECOND)).toBe("26:57");
        expect(formatActivityClock(HOUR + 2 * MINUTE + 3 * SECOND)).toBe("1:02:03");
        expect(formatActivityClock(-5)).toBe("0:00");
    });

    it("uses Discord's thresholds for how long ago", () => {
        const now = 100 * DAY;
        expect(formatActivityAgo(i18n, now - 30 * SECOND, now)).toBe("seconds:30");
        expect(formatActivityAgo(i18n, now - 5 * MINUTE, now)).toBe("minutes:5");
        expect(formatActivityAgo(i18n, now - 7 * HOUR, now)).toBe("hours:7");
        expect(formatActivityAgo(i18n, now - 13 * HOUR, now)).toBe("days:1");
        expect(formatActivityAgo(i18n, now - 8 * DAY, now)).toBe("days:8");
        expect(formatActivityAgo(i18n, now - 10 * DAY, now)).toBe("weeks:1");
        expect(formatActivityAgo(i18n, now - 40 * DAY, now)).toBe("months:1");
    });

    it("says the largest whole unit for a gap", () => {
        const now = 1000 * DAY;
        expect(formatActivityGap(i18n, now - 7 * 30 * DAY, now)).toBe("months:7");
        expect(formatActivityGap(i18n, now - 15 * DAY, now)).toBe("weeks:2");
        expect(formatActivityGap(i18n, now - 3 * DAY, now)).toBe("days:3");
        expect(formatActivityGap(i18n, now, now)).toBe("days:1");
    });
});
