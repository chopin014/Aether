/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { addedKey, GameDetector } from "./GameDetector.js";
import { GameIndex } from "./GameIndex.js";
import type { InstallDirIdentifier } from "./InstallDirIdentifier.js";
import type { DetectionOverrides, ProcessInfo } from "./types.js";

const index = new GameIndex({
    v: 1,
    built: "2026-12-04",
    games: [
        ["Q16972008", "Factorio", 1],
        ["Q1", "Hades", 1],
        ["Q86919275", "Valorant", 1],
        ["Q2", "Rocket League", 1],
        ["steam:431960", "Wallpaper Engine", 3],
    ],
    exe: {
        win32: { "valorant.exe": [[2, "valorant", ""]] },
        linux: { factorio: [[0, "x64", ""]], wallpaper: [[4, "", ""]] },
    },
    sku: {
        steam: { "427520": 0, "431960": 4 },
        umu: { "umu-1145360": 1 },
        epic: { "9773aa1aa54f4f7b80e44bef04986cea": 3 },
    },
    nonGames: [{ id: "aether:browser-firefox", name: "Firefox", executables: [{ os: "linux", name: "firefox" }] }],
    exclusions: { executables: ["unitycrashhandler64.exe"], patterns: [] },
});

const NO_OVERRIDES: DetectionOverrides = { added: {}, renamed: {}, disabled: [] };

function proc(p: Partial<ProcessInfo> & { pid: number; exePath: string }): ProcessInfo {
    return { args: [], startedAt: 1000 + p.pid, ...p };
}

function detector(processes: ProcessInfo[], overrides = NO_OVERRIDES, installDir: Partial<InstallDirIdentifier> = {}) {
    const scanner = { scan: vi.fn(async () => processes) };
    const dirs = {
        identify: vi.fn(async () => null),
        forget: vi.fn(),
        ...installDir,
    } as unknown as InstallDirIdentifier;
    return { scanner, dirs, detector: new GameDetector(scanner, index, dirs, overrides, "linux") };
}

describe("GameDetector", () => {
    it("never shows known software as a game or offers it as one", async () => {
        const { detector: d } = detector([
            proc({ pid: 70, exePath: "/s/steamapps/common/wallpaper_engine/launcher", env: { SteamAppId: "431960" } }),
            proc({ pid: 71, exePath: "/home/a/Games/Wallpaper/wallpaper" }),
        ]);
        const { snapshot } = await d.detect();
        expect(snapshot.games).toEqual([]);
        expect(snapshot.candidates).toEqual([]);
    });

    it("identifies Steam games from the launcher environment and reports the game's own process", async () => {
        const env = { SteamAppId: "427520" };
        const { detector: d } = detector([
            proc({ pid: 10, exePath: "/home/a/.steam/steam/ubuntu12_32/reaper", env }),
            proc({
                pid: 11,
                exePath: "/home/a/.steam/steam/steamapps/common/Factorio/bin/x64/factorio",
                env,
                ppid: 10,
            }),
        ]);
        const { snapshot } = await d.detect();
        expect(snapshot.games).toEqual([
            expect.objectContaining({
                key: "Q16972008",
                name: "Factorio",
                pid: 11,
                startedAt: 1010,
                platform: "steam",
                source: "launcher-env",
                store: { distributor: "steam", id: "427520" },
            }),
        ]);
    });

    it("uses umu GAMEID for Heroic/Lutris launches under Proton and keeps unknown Steam apps by id", async () => {
        const { detector: d } = detector([
            proc({
                pid: 20,
                exePath: "/home/a/Games/Heroic/Hades/x64/Hades.exe",
                wine: true,
                env: { GAMEID: "umu-1145360", STORE: "egs" },
                ppid: 19,
            }),
            proc({ pid: 19, exePath: "/opt/Heroic/heroic", args: ["--no-sandbox"] }),
            proc({ pid: 30, exePath: "/x/steamapps/common/New/new", env: { SteamAppId: "999999" } }),
        ]);
        const { snapshot } = await d.detect();
        expect(snapshot.games.map((g) => [g.key, g.name, g.platform])).toEqual([
            ["Q1", "Hades", "heroic"],
            ["steam:999999", "Steam app 999999", "steam"],
        ]);
    });

    it("falls back to install-folder store files, then the game list by executable", async () => {
        const identify = vi.fn(async (path: string) =>
            path.includes("RocketLeague")
                ? {
                      store: { distributor: "epic" as const, id: "9773AA1AA54F4F7B80E44BEF04986CEA" },
                      installDir: "/g/RocketLeague",
                  }
                : null,
        );
        const { detector: d } = detector(
            [
                proc({ pid: 40, exePath: "/g/RocketLeague/Binaries/Win64/RocketLeague.exe", wine: true }),
                proc({ pid: 41, exePath: "C:/Games/VALORANT/VALORANT.exe", wine: true }),
            ],
            NO_OVERRIDES,
            { identify } as Partial<InstallDirIdentifier>,
        );
        const { snapshot } = await d.detect();
        expect(snapshot.games.map((g) => [g.name, g.source, g.platform])).toEqual([
            ["Rocket League", "install-dir", "epic"],
            ["Valorant", "index", "wine"],
        ]);
        // Wine drive paths cannot be read on Linux, so they never reach the folder lookup.
        expect(identify).toHaveBeenCalledTimes(1);
    });

    it("honours games the user added, renamed or turned off", async () => {
        const overrides: DetectionOverrides = {
            added: { [addedKey("/home/a/Games/Indie/indie.x86_64")]: "My Indie Game" },
            renamed: { Q16972008: "Factorio (modded)" },
            disabled: ["Q1"],
        };
        const { detector: d } = detector(
            [
                proc({ pid: 50, exePath: "/home/a/Games/Indie/indie.x86_64" }),
                proc({
                    pid: 51,
                    exePath: "/s/steamapps/common/Factorio/bin/x64/factorio",
                    env: { SteamAppId: "427520" },
                }),
                proc({ pid: 52, exePath: "/h/Hades.exe", wine: true, env: { GAMEID: "umu-1145360" } }),
            ],
            overrides,
        );
        const { snapshot } = await d.detect();
        expect(snapshot.games.map((g) => [g.key, g.name, g.source])).toEqual([
            [addedKey("/home/a/Games/Indie/indie.x86_64"), "My Indie Game", "user"],
            ["Q16972008", "Factorio (modded)", "launcher-env"],
        ]);
    });

    it("keys programs by a hash of their path, never the path itself", () => {
        const key = addedKey("/home/alice/Games/Indie/indie.x86_64");
        expect(key).toMatch(/^exe:[0-9a-f]{16}$/);
        expect(key).toBe(addedKey("/HOME/alice/Games/Indie/indie.x86_64"));
        expect(key).not.toBe(addedKey("/home/alice/Games/Other/other"));
    });

    it("offers unrecognised Wine programs and programs in game folders, never system or excluded ones", async () => {
        const { detector: d } = detector([
            proc({ pid: 60, exePath: "/home/a/Games/Unknown/unknown.exe", wine: true }),
            proc({ pid: 61, exePath: "/home/a/Games/Native/native-game" }),
            proc({ pid: 62, exePath: "/usr/bin/nautilus" }),
            proc({ pid: 63, exePath: "/home/a/Games/X/UnityCrashHandler64.exe", wine: true }),
            proc({ pid: 64, exePath: "/usr/lib/firefox/firefox" }),
            proc({ pid: 65, exePath: "/home/a/bin/tool" }),
        ]);
        const { snapshot } = await d.detect();
        expect(snapshot.games).toEqual([]);
        expect(snapshot.candidates.map((c) => [c.pid, c.name, c.platform])).toEqual([
            [60, "unknown", "wine"],
            [61, "native-game", "native"],
        ]);
        // Adding a candidate under its key makes the detector recognise it.
        expect(snapshot.candidates[1].key).toBe(addedKey("/home/a/Games/Native/native-game"));
    });

    it("reports a change only when the running set changes", async () => {
        const list = [
            proc({ pid: 70, exePath: "/s/steamapps/common/Factorio/bin/x64/factorio", env: { SteamAppId: "427520" } }),
        ];
        const { detector: d, scanner } = detector(list);
        expect((await d.detect()).changed).toBe(true);
        expect((await d.detect()).changed).toBe(false);
        scanner.scan.mockResolvedValueOnce([]);
        expect((await d.detect()).changed).toBe(true);
    });
});
