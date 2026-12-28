import { describe, expect, it, vi } from "vitest";

import { FlatpakApps } from "./FlatpakApps.js";
import { addedKey, GameDetector } from "./GameDetector.js";
import { GameIndex } from "./GameIndex.js";
import { InstallDirIdentifier } from "./InstallDirIdentifier.js";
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

    it("never shows Windows' own apps or unknown Store apps, even when the list calls them games", async () => {
        // A list as it was before 2026-12-15: Store catalogues had filed Movies & TV and the Xbox app as games.
        const windowsIndex = new GameIndex({
            v: 1,
            built: "2026-12-09",
            games: [
                ["Q15941410", "Microsoft Movies & TV", 1],
                ["Q736181", "Xbox App", 1],
                ["Q142315868", "Photos", 1],
                ["Q6016926", "Minecraft: Bedrock Edition", 1],
            ],
            exe: { win32: { "photos.exe": [[2, "", ""]] } },
            sku: {
                xbox_pfn: {
                    "microsoft.zunevideo_8wekyb3d8bbwe": 0,
                    "microsoft.gamingapp_8wekyb3d8bbwe": 1,
                    "microsoft.minecraftuwp_8wekyb3d8bbwe": 3,
                },
            },
            nonGames: [],
            exclusions: { executables: [], patterns: [] },
        });
        const apps = "C:/Program Files/WindowsApps";
        const processes = [
            proc({ pid: 80, exePath: `${apps}/Microsoft.ZuneVideo_10.22091.10061.0_x64__8wekyb3d8bbwe/Video.UI.exe` }),
            proc({ pid: 81, exePath: `${apps}/Microsoft.GamingApp_2511.1001.30.0_x64__8wekyb3d8bbwe/XboxPcApp.exe` }),
            proc({
                pid: 82,
                exePath: `${apps}/Microsoft.WindowsCalculator_11.2502.2.0_x64__8wekyb3d8bbwe/CalculatorApp.exe`,
            }),
            // The list knows another program called photos.exe; inside the Photos app's package it is still the app.
            proc({
                pid: 83,
                exePath: `${apps}/Microsoft.Windows.Photos_2025.11050.21001.0_x64__8wekyb3d8bbwe/Photos.exe`,
            }),
            proc({ pid: 84, exePath: `${apps}/SpotifyAB.SpotifyMusic_1.278.418.0_x64__zpdnekdrzrea0/Spotify.exe` }),
            proc({
                pid: 85,
                exePath: `${apps}/Microsoft.MinecraftUWP_1.21.4401.0_x64__8wekyb3d8bbwe/Minecraft.Windows.exe`,
            }),
            // Outside a Store package the file name still identifies the game.
            proc({ pid: 86, exePath: "D:/Games/Photos/Photos.exe" }),
        ];
        const scanner = { scan: vi.fn(async () => processes) };
        const d = new GameDetector(scanner, windowsIndex, new InstallDirIdentifier(), NO_OVERRIDES, "win32");
        const { snapshot } = await d.detect();
        expect(snapshot.games.map((g) => [g.pid, g.name, g.source, g.platform])).toEqual([
            [85, "Minecraft: Bedrock Edition", "install-dir", "xbox"],
            [86, "Photos", "index", "native"],
        ]);
        expect(snapshot.candidates).toEqual([]);
    });

    it("never shows a Flatpak app as a game unless its desktop entry calls it one", async () => {
        // The list knows a small game whose program is called `zen`, the same name as Zen Browser's.
        const flatpakIndex = new GameIndex({
            v: 1,
            built: "2026-12-15",
            games: [
                ["igdb:50466", "Zen Puzzle Garden", 0],
                ["Q1", "Hades", 1],
            ],
            exe: { linux: { zen: [[0, "", ""]], hades: [[1, "", ""]] }, win32: { "hades.exe": [[1, "", ""]] } },
            sku: {},
            nonGames: [],
            exclusions: { executables: [], patterns: [] },
        });
        const entries: Record<string, string> = {
            "/fp/app.zen_browser.zen.desktop": "[Desktop Entry]\nName=Zen Browser\nCategories=Network;WebBrowser;\n",
            "/fp/com.usebottles.bottles.desktop": "[Desktop Entry]\nName=Bottles\nCategories=Utility;\n",
            "/fp/org.example.Hades.desktop":
                "[Desktop Entry]\nName=Hades\nCategories=Game;ActionGame;\n[Desktop Action new]\nCategories=Utility;\n",
        };
        const flatpaks = new FlatpakApps(["/fp"], async (path) => {
            if (path in entries) return entries[path];
            throw new Error("ENOENT");
        });
        const processes = [
            proc({ pid: 90, exePath: "/app/zen/zen", flatpak: true, flatpakId: "app.zen_browser.zen" }),
            // A Wine game run from a Flatpak that is not a game launcher, such as Bottles, is still a game.
            proc({
                pid: 91,
                exePath: "/home/a/Games/Hades/Hades.exe",
                wine: true,
                flatpak: true,
                flatpakId: "com.usebottles.bottles",
            }),
            proc({ pid: 92, exePath: "/app/bin/hades", flatpak: true, flatpakId: "org.example.Hades" }),
            // Outside Flatpak, or when the app's desktop entry cannot be read, the list decides as before.
            proc({ pid: 93, exePath: "/home/a/Games/zen/zen" }),
            proc({ pid: 94, exePath: "/app/bin/hades", flatpak: true, flatpakId: "org.unknown.App" }),
        ];
        const scanner = { scan: vi.fn(async () => processes) };
        const dirs = { identify: vi.fn(async () => null), forget: vi.fn() } as unknown as InstallDirIdentifier;
        const d = new GameDetector(scanner, flatpakIndex, dirs, NO_OVERRIDES, "linux", flatpaks);
        const { snapshot } = await d.detect();
        expect(snapshot.games.map((g) => [g.name, g.pid])).toEqual([
            ["Hades", 91],
            ["Zen Puzzle Garden", 93],
        ]);
        expect(snapshot.candidates).toEqual([]);
    });
});
