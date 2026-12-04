/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { parseElapsed, parsePs } from "./MacProcessScanner.js";

describe("MacProcessScanner parsing", () => {
    it("parses ps elapsed times", () => {
        expect(parseElapsed("05:07")).toBe(307_000);
        expect(parseElapsed("01:00:00")).toBe(3_600_000);
        expect(parseElapsed("2-03:04:05")).toBe(((2 * 24 + 3) * 3600 + 4 * 60 + 5) * 1000);
        expect(parseElapsed("bogus")).toBeUndefined();
    });

    it("keeps the user's processes with full paths, including paths with spaces", () => {
        const out = [
            "  100     1   501      01:00 /Applications/Hades.app/Contents/MacOS/Hades",
            "  101     1     0      01:00 /usr/sbin/syslogd",
            "  102     1   501      01:00 Finder",
            "  103   100   501   02:00:00 /Users/a/Library/Application Support/Steam/steamapps/common/X/X.app/Contents/MacOS/X",
            "  104     1   501      00:01 /Applications/Aether.app/Contents/MacOS/Aether",
        ].join("\n");
        const procs = parsePs(out, 501, 10_000_000, 104);
        expect(procs.map((p) => [p.pid, p.exePath, p.startedAt])).toEqual([
            [100, "/Applications/Hades.app/Contents/MacOS/Hades", 10_000_000 - 60_000],
            [
                103,
                "/Users/a/Library/Application Support/Steam/steamapps/common/X/X.app/Contents/MacOS/X",
                10_000_000 - 7_200_000,
            ],
        ]);
    });
});
