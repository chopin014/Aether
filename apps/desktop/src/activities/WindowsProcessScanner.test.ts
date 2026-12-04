/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import {
    fileTimeToMs,
    splitCommandLine,
    WindowsProcessScanner,
    type Win32ProcessApi,
} from "./WindowsProcessScanner.js";

describe("splitCommandLine", () => {
    it("follows CommandLineToArgvW quoting rules", () => {
        expect(
            splitCommandLine('"C:\\Program Files\\Java\\javaw.exe" -cp "a b.jar" net.minecraft.client.main.Main'),
        ).toEqual(["C:\\Program Files\\Java\\javaw.exe", "-cp", "a b.jar", "net.minecraft.client.main.Main"]);
        expect(splitCommandLine('x.exe "say \\"hi\\"" C:\\path\\')).toEqual(["x.exe", 'say "hi"', "C:\\path\\"]);
        expect(splitCommandLine('x.exe ""  y')).toEqual(["x.exe", "", "y"]);
    });
});

describe("fileTimeToMs", () => {
    it("converts FILETIME to Unix milliseconds", () => {
        // 2026-12-04T00:00:00Z
        const ms = Date.UTC(2026, 11, 4);
        const ft = BigInt(ms + 11_644_473_600_000) * 10_000n;
        expect(fileTimeToMs(Number(ft & 0xffffffffn), Number(ft >> 32n))).toBe(ms);
    });
});

describe("WindowsProcessScanner", () => {
    function api(): Win32ProcessApi & { details: ReturnType<typeof vi.fn> } {
        return {
            snapshot: vi.fn(() => [
                { pid: 0, ppid: 0, exeName: "[System Process]" },
                { pid: 4, ppid: 0, exeName: "System" },
                { pid: 100, ppid: 50, exeName: "javaw.exe" },
                { pid: 200, ppid: 50, exeName: "svchost.exe" },
                { pid: 300, ppid: 50, exeName: "protected.exe" },
            ]),
            details: vi.fn((pid: number) =>
                pid === 100
                    ? {
                          sessionId: 1,
                          imagePath: "C:\\Java\\bin\\javaw.exe",
                          startedAt: 1234,
                          commandLine: '"C:\\Java\\bin\\javaw.exe" net.minecraft.client.main.Main',
                      }
                    : pid === 200
                      ? { sessionId: 0, imagePath: "C:\\Windows\\System32\\svchost.exe" }
                      : { sessionId: 1 },
            ),
            currentSessionId: () => 1,
        };
    }

    it("returns this session's processes with forward-slash paths and arguments", async () => {
        const scanner = new WindowsProcessScanner(api(), 999);
        expect(await scanner.scan()).toEqual([
            {
                pid: 100,
                ppid: 50,
                exePath: "C:/Java/bin/javaw.exe",
                args: ["net.minecraft.client.main.Main"],
                startedAt: 1234,
            },
        ]);
    });

    it("queries each process once while it keeps running", async () => {
        const fake = api();
        const scanner = new WindowsProcessScanner(fake, 999);
        await scanner.scan();
        await scanner.scan();
        expect(fake.details).toHaveBeenCalledTimes(3);
    });
});
