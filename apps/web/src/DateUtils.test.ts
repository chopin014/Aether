/*
Copyright 2024 New Vector Ltd.
Copyright 2021 Šimon Brandner <simon.bra.ag@gmail.com>

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeAll, afterAll } from "vitest";
import { REPEATABLE_DATE } from "test-utils";

import {
    formatSeconds,
    formatRelativeTime,
    formatDuration,
    formatFullDateNoDayISO,
    formatTimeLeft,
    formatPreciseDuration,
    formatLocalDateShort,
    getDaysArray,
    formatFullDateNoDayNoTime,
    formatTime,
    formatFullTime,
    formatFullDate,
    formatFullDateNoTime,
    formatDate,
    formatMessageSentTime,
    HOUR_MS,
    MINUTE_MS,
    DAY_MS,
} from "./DateUtils";
import * as languageSettings from "./i18n/settings";

describe("getDaysArray", () => {
    it("should return Sunday-Saturday in long mode", () => {
        expect(getDaysArray("long")).toMatchInlineSnapshot(`
            [
              "Sunday",
              "Monday",
              "Tuesday",
              "Wednesday",
              "Thursday",
              "Friday",
              "Saturday",
            ]
        `);
    });
    it("should return Sun-Sat in short mode", () => {
        expect(getDaysArray("short")).toMatchInlineSnapshot(`
            [
              "Sun",
              "Mon",
              "Tue",
              "Wed",
              "Thu",
              "Fri",
              "Sat",
            ]
        `);
    });
    it("should return S-S in narrow mode", () => {
        expect(getDaysArray("narrow")).toMatchInlineSnapshot(`
            [
              "S",
              "M",
              "T",
              "W",
              "T",
              "F",
              "S",
            ]
        `);
    });
});

describe("formatDate", () => {
    beforeAll(() => {
        vi.useFakeTimers();
        vi.setSystemTime(REPEATABLE_DATE);
    });

    afterAll(() => {
        vi.setSystemTime(vi.getRealSystemTime());
        vi.useRealTimers();
    });

    it("should return time string if date is within same day", () => {
        const date = new Date(REPEATABLE_DATE.getTime() + 2 * HOUR_MS + 12 * MINUTE_MS);
        // We use en-US for these tests because there was a change in Node 22.12 which removed
        // the comma after the weekday for en-GB which makes the test output different things
        // on different node versions. I'm not sure what a better fix would be, so let's just use
        // a locale that happens to have a more stable formatting right now.
        expect(formatDate(date, false, "en-US")).toMatchInlineSnapshot(`"19:10"`);
    });

    it("should return time string with weekday if date is within last 6 days", () => {
        const date = new Date(REPEATABLE_DATE.getTime() - 6 * DAY_MS + 2 * HOUR_MS + 12 * MINUTE_MS);
        expect(formatDate(date, false, "en-US")).toMatchInlineSnapshot(`"Fri 19:10"`);
    });

    it("should return time & date string without year if it is within the same year", () => {
        const date = new Date(REPEATABLE_DATE.getTime() - 66 * DAY_MS + 2 * HOUR_MS + 12 * MINUTE_MS);
        expect(formatDate(date, false, "en-US")).toMatchInlineSnapshot(`"Mon, Sep 12, 19:10"`);
    });

    it("should return full time & date string otherwise", () => {
        const date = new Date(REPEATABLE_DATE.getTime() - 666 * DAY_MS + 2 * HOUR_MS + 12 * MINUTE_MS);
        expect(formatDate(date, false, "en-US")).toMatchInlineSnapshot(`"Wed, Jan 20, 2021, 19:10"`);
    });
});

describe("formatFullDateNoTime", () => {
    it("should match given locale en-GB", () => {
        expect(formatFullDateNoTime(REPEATABLE_DATE, "en-GB")).toMatchInlineSnapshot(`"Thu, 17 Nov 2022"`);
    });
});

describe("formatFullDate", () => {
    it("correctly formats with seconds", () => {
        expect(formatFullDate(REPEATABLE_DATE, true, true, "en-GB")).toMatchInlineSnapshot(
            `"Thu, 17 Nov 2022, 4:58:32 pm"`,
        );
    });
    it("correctly formats without seconds", () => {
        expect(formatFullDate(REPEATABLE_DATE, false, false, "en-GB")).toMatchInlineSnapshot(
            `"Thu, 17 Nov 2022, 16:58"`,
        );
    });
});

describe("formatFullTime", () => {
    it("correctly formats 12 hour mode", () => {
        expect(formatFullTime(REPEATABLE_DATE, true, "en-GB")).toMatchInlineSnapshot(`"4:58:32 pm"`);
    });
    it("correctly formats 24 hour mode", () => {
        expect(formatFullTime(REPEATABLE_DATE, false, "en-GB")).toMatchInlineSnapshot(`"16:58:32"`);
    });
});

describe("formatTime", () => {
    it("correctly formats 12 hour mode", () => {
        expect(formatTime(REPEATABLE_DATE, true, "en-GB")).toMatchInlineSnapshot(`"4:58 pm"`);
    });
    it("correctly formats 24 hour mode", () => {
        expect(formatTime(REPEATABLE_DATE, false, "en-GB")).toMatchInlineSnapshot(`"16:58"`);
    });
});

describe("date formatters", () => {
    // Taken before any test spies on it.
    const RealDateTimeFormat = Intl.DateTimeFormat;

    it("are made once per locale and options, and reused", () => {
        const make = vi.spyOn(Intl, "DateTimeFormat");
        // Reading the system time zone also makes a formatter, with no locale; count only the ones for a locale.
        const made = (): number => make.mock.calls.filter(([locale]) => locale !== undefined).length;
        const date = new Date(REPEATABLE_DATE);
        const first = formatTime(date, false, "fr-CA");
        expect(formatTime(date, false, "fr-CA")).toBe(first);
        expect(made()).toBe(1);

        formatTime(date, true, "fr-CA");
        formatTime(date, false, "de-AT");
        expect(made()).toBe(3);
        make.mockRestore();
    });

    it("follow a change of the system time zone while the app is open", () => {
        // A formatter made without a time zone keeps the system zone of the moment it was made, as in the browser.
        // Changing TZ does not reach the test worker's Intl, so the system zone is simulated here.
        let systemZone = "UTC";
        const make = vi
            .spyOn(Intl, "DateTimeFormat")
            // A function, not an arrow, because the code under test calls it with `new`.
            .mockImplementation(function (locale?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
                return new RealDateTimeFormat(locale, { ...options, timeZone: options?.timeZone ?? systemZone });
            });
        const start = Date.now() + 10_000;
        const now = vi.spyOn(Date, "now");
        try {
            const date = new Date(Date.UTC(2022, 0, 15, 12, 0));
            now.mockReturnValue(start);
            expect(formatTime(date, false, "en-GB")).toBe("12:00");

            systemZone = "Asia/Tokyo";
            now.mockReturnValue(start + 2000);
            expect(formatTime(date, false, "en-GB")).toBe("21:00");
        } finally {
            now.mockRestore();
            make.mockRestore();
        }
    });

    it("make each formatter in the time zone its cache entry is for", () => {
        // The system zone is read at most once a second, so it can change between that read and making a formatter.
        let systemZone = "UTC";
        const make = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (
            locale?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            return new RealDateTimeFormat(locale, { ...options, timeZone: options?.timeZone ?? systemZone });
        });
        const start = Date.now() + 100_000;
        const now = vi.spyOn(Date, "now");
        try {
            // A locale no other test uses, so no formatter for it is cached yet.
            const date = new Date(Date.UTC(2022, 0, 15, 12, 0));
            now.mockReturnValue(start);
            expect(formatTime(date, false, "en-IE")).toBe("12:00");

            // The zone changes before it is read again, and a formatter is first made then.
            systemZone = "Asia/Tokyo";
            now.mockReturnValue(start + 500);
            formatFullTime(date, false, "en-IE");
            now.mockReturnValue(start + 2000);
            expect(formatFullTime(date, false, "en-IE")).toBe("21:00:00");

            // Back in the first zone, its formatter shows that zone's time.
            systemZone = "UTC";
            now.mockReturnValue(start + 4000);
            expect(formatFullTime(date, false, "en-IE")).toBe("12:00:00");
        } finally {
            now.mockRestore();
            make.mockRestore();
        }
    });
});

describe("formatSeconds", () => {
    it("correctly formats time with hours", () => {
        expect(formatSeconds(60 * 60 * 3 + 60 * 31 + 55)).toBe("03:31:55");
        expect(formatSeconds(60 * 60 * 3 + 60 * 0 + 55)).toBe("03:00:55");
        expect(formatSeconds(60 * 60 * 3 + 60 * 31 + 0)).toBe("03:31:00");
        expect(formatSeconds(-(60 * 60 * 3 + 60 * 31 + 0))).toBe("-03:31:00");
    });

    it("correctly formats time without hours", () => {
        expect(formatSeconds(60 * 60 * 0 + 60 * 31 + 55)).toBe("31:55");
        expect(formatSeconds(60 * 60 * 0 + 60 * 0 + 55)).toBe("00:55");
        expect(formatSeconds(60 * 60 * 0 + 60 * 31 + 0)).toBe("31:00");
        expect(formatSeconds(-(60 * 60 * 0 + 60 * 31 + 0))).toBe("-31:00");
    });
});

describe("formatRelativeTime", () => {
    beforeAll(() => {
        vi.useFakeTimers();
        // Tuesday, 2 November 2021 11:18:03 UTC
        vi.setSystemTime(1635851883000);
    });

    afterAll(() => {
        vi.setSystemTime(vi.getRealSystemTime());
        vi.useRealTimers();
    });

    it("returns hour format for events created in the same day", () => {
        // Tuesday, 2 November 2021 11:01:00 UTC
        const date = new Date(Date.UTC(2021, 10, 2, 11, 1, 23, 0));
        expect(formatRelativeTime(date)).toBe("11:01");
    });

    it("returns month and day for events created less than 24h ago but on a different day", () => {
        // Monday, 1 November 2021 11:18:04 UTC, 23h 59m 59s before the frozen current time
        const date = new Date(Date.UTC(2021, 10, 1, 11, 18, 4, 0));
        expect(formatRelativeTime(date)).toBe("Nov 1");
    });

    it("honours the hour format setting", () => {
        const date = new Date(Date.UTC(2021, 10, 2, 11, 1, 23, 0));
        expect(formatRelativeTime(date)).toBe("11:01");
        expect(formatRelativeTime(date, false)).toBe("11:01");
        expect(formatRelativeTime(date, true)).toBe("11:01 AM");
    });

    it("returns month and day for events created in the current year", () => {
        const date = new Date(1632567741000);
        expect(formatRelativeTime(date, true)).toBe("Sep 25");
    });

    it("does not return a leading 0 for single digit days", () => {
        const date = new Date(1635764541000);
        expect(formatRelativeTime(date, true)).toBe("Nov 1");
    });

    it("appends the year for events created in previous years", () => {
        const date = new Date(1604142141000);
        expect(formatRelativeTime(date, true)).toBe("Oct 31, 2020");
    });

    it("orders the month and day to suit the locale", () => {
        const date = new Date(Date.UTC(2021, 9, 25, 11, 1, 23, 0));
        expect(formatRelativeTime(date, false, "en-GB")).toBe("25 Oct");
        expect(formatRelativeTime(date, false, "ja")).toBe("10月25日");
    });

    it("appends the year in the position the locale expects", () => {
        const date = new Date(Date.UTC(2020, 9, 31, 11, 1, 23, 0));
        expect(formatRelativeTime(date, false, "en-GB")).toBe("31 Oct 2020");
        expect(formatRelativeTime(date, false, "ja")).toBe("2020年10月31日");
    });

    it("passes the locale through to the time format", () => {
        const date = new Date(Date.UTC(2021, 10, 2, 11, 1, 23, 0));
        expect(formatRelativeTime(date, true, "en-GB")).toBe("11:01 am");
    });
});

describe("formatDuration()", () => {
    type TestCase = [string, string, number];

    const MINUTE_MS = 60000;
    const HOUR_MS = MINUTE_MS * 60;

    it.each<TestCase>([
        ["rounds up to nearest day when more than 24h - 40 hours", "2d", 40 * HOUR_MS],
        ["rounds down to nearest day when more than 24h - 26 hours", "1d", 26 * HOUR_MS],
        ["24 hours", "1d", 24 * HOUR_MS],
        ["rounds to nearest hour when less than 24h - 23h", "23h", 23 * HOUR_MS],
        ["rounds to nearest hour when less than 24h - 6h and 10min", "6h", 6 * HOUR_MS + 10 * MINUTE_MS],
        ["rounds to nearest hours when less than 24h", "2h", 2 * HOUR_MS + 124234],
        ["rounds to nearest minute when less than 1h - 59 minutes", "59m", 59 * MINUTE_MS],
        ["rounds to nearest minute when less than 1h -  1 minute", "1m", MINUTE_MS],
        ["rounds to nearest second when less than 1min - 59 seconds", "59s", 59000],
        ["rounds to 0 seconds when less than a second - 123ms", "0s", 123],
    ])("%s formats to %s", (_description, expectedResult, input) => {
        expect(formatDuration(input)).toEqual(expectedResult);
    });
});

describe("formatPreciseDuration", () => {
    const MINUTE_MS = 1000 * 60;
    const HOUR_MS = MINUTE_MS * 60;
    const DAY_MS = HOUR_MS * 24;

    it.each<[string, string, number]>([
        ["3 days, 6 hours, 48 minutes, 59 seconds", "3d 6h 48m 59s", 3 * DAY_MS + 6 * HOUR_MS + 48 * MINUTE_MS + 59000],
        ["6 hours, 48 minutes, 59 seconds", "6h 48m 59s", 6 * HOUR_MS + 48 * MINUTE_MS + 59000],
        ["48 minutes, 59 seconds", "48m 59s", 48 * MINUTE_MS + 59000],
        ["59 seconds", "59s", 59000],
        ["0 seconds", "0s", 0],
    ])("%s formats to %s", (_description, expectedResult, input) => {
        expect(formatPreciseDuration(input)).toEqual(expectedResult);
    });
});

describe("formatFullDateNoDayISO", () => {
    it("should return ISO format", () => {
        expect(formatFullDateNoDayISO(REPEATABLE_DATE)).toEqual("2022-11-17T16:58:32.517Z");
    });
});

describe("formatFullDateNoDayNoTime", () => {
    it("should return a date formatted for en-GB locale", () => {
        expect(formatFullDateNoDayNoTime(REPEATABLE_DATE, "en-GB")).toMatchInlineSnapshot(`"17/11/2022"`);
    });
});

describe("formatTimeLeft", () => {
    it.each([
        [0, "0s left"],
        [23, "23s left"],
        [60 + 23, "1m 23s left"],
        [60 * 60, "1h 0m 0s left"],
        [60 * 60 + 23, "1h 0m 23s left"],
        [5 * 60 * 60 + 7 * 60 + 23, "5h 7m 23s left"],
    ])("should format %s to %s", (seconds: number, expected: string) => {
        expect(formatTimeLeft(seconds)).toBe(expected);
    });
});

describe("formatLocalDateShort()", () => {
    const timestamp = new Date("Fri Dec 17 2021 09:09:00 GMT+0100 (Central European Standard Time)").getTime();
    it("formats date correctly by locale", () => {
        const locale = vi.spyOn(languageSettings, "getUserLanguage");

        // format is DD/MM/YY
        locale.mockReturnValue("en-GB");
        expect(formatLocalDateShort(timestamp)).toEqual("17/12/21");

        // US date format is MM/DD/YY
        locale.mockReturnValue("en-US");
        expect(formatLocalDateShort(timestamp)).toEqual("12/17/21");

        locale.mockReturnValue("de-DE");
        expect(formatLocalDateShort(timestamp)).toEqual("17.12.21");
    });
});

describe("formatMessageSentTime", () => {
    // Midday, so a day either side never crosses a time zone boundary in the test environment.
    const now = new Date("2026-11-02T12:00:00Z");

    it("shows only the time for today", () => {
        expect(formatMessageSentTime(new Date("2026-11-02T09:05:00Z"), false, "en-GB", now)).toBe(
            formatTime(new Date("2026-11-02T09:05:00Z"), false, "en-GB"),
        );
    });

    it("says yesterday with the time", () => {
        const date = new Date("2026-11-01T16:13:00Z");
        expect(formatMessageSentTime(date, false, "en-GB", now)).toBe(
            `Yesterday at ${formatTime(date, false, "en-GB")}`,
        );
    });

    it("shows the whole date with the time for anything older, in the locale's order", () => {
        const date = new Date("2026-04-08T16:13:00Z");
        const time = formatTime(date, false, "en-GB");
        expect(formatMessageSentTime(date, false, "pt-BR", now)).toBe(
            `08/04/2026, ${formatTime(date, false, "pt-BR")}`,
        );
        expect(formatMessageSentTime(date, false, "en-GB", now)).toBe(`08/04/2026, ${time}`);
        expect(formatMessageSentTime(date, false, "en-US", now)).toBe(
            `04/08/2026, ${formatTime(date, false, "en-US")}`,
        );
    });
});
