/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { GameIndex, type GameIndexData } from "./GameIndex.js";

export const SAMPLE_INDEX: GameIndexData = {
    v: 1,
    built: "2026-12-04",
    games: [
        ["Q16972008", "Factorio", 1],
        ["Q49740", "Minecraft", 1],
        ["Q86919275", "Valorant", 1],
        ["steam:999", "Obscure Thing", 0],
        ["Q1", "Hades", 1],
        ["Q2", "Hades II", 1],
        ["steam:431960", "Wallpaper Engine", 3],
    ],
    exe: {
        win32: {
            "factorio.exe": [[0, "x64", ""]],
            "javaw.exe": [[1, "", "net.minecraft"]],
            "valorant.exe": [[2, "valorant", ""]],
            "hades.exe": [[4, "x64", ""]],
            "wallpaper64.exe": [[6, "", ""]],
        },
        linux: { factorio: [[0, "x64", ""]] },
    },
    sku: {
        steam: { "427520": 0, "1145360": 5, "431960": 6 },
        epic: { "9773aa1aa54f4f7b80e44bef04986cea": 3 },
        umu: { "umu-1": 4 },
        xbox_pfn: { "microsoft.minecraftuwp_8wekyb3d8bbwe": 1 },
    },
    nonGames: [{ id: "aether:browser-firefox", name: "Firefox", executables: [{ os: "win32", name: "firefox.exe" }] }],
    exclusions: { executables: ["unitycrashhandler64.exe"], patterns: ["vc_?redist.*\\.exe$", "^unins\\d+\\.exe$"] },
};

describe("GameIndex", () => {
    const index = new GameIndex(SAMPLE_INDEX);

    it("matches an executable only inside its folder", () => {
        expect(index.matchExecutable("win32", "C:\\Games\\Factorio\\bin\\x64\\Factorio.exe")?.name).toBe("Factorio");
        expect(index.matchExecutable("win32", "C:\\Other\\factorio.exe")).toBeUndefined();
        expect(index.matchExecutable("linux", "/home/a/.steam/steamapps/common/Factorio/bin/x64/factorio")?.id).toBe(
            "Q16972008",
        );
    });

    it("requires listed arguments on the command line", () => {
        expect(
            index.matchExecutable("win32", "C:/Java/bin/javaw.exe", ["-cp", "x.jar", "net.minecraft.client.main.Main"])
                ?.name,
        ).toBe("Minecraft");
        expect(index.matchExecutable("win32", "C:/Java/bin/javaw.exe", ["-jar", "tool.jar"])).toBeUndefined();
    });

    it("looks Unreal shipping binaries up as their bootstrap", () => {
        expect(
            index.matchExecutable("win32", "C:/Elsewhere/live/ShooterGame/Binaries/Win64/VALORANT-Win64-Shipping.exe"),
        ).toBeUndefined();
        expect(
            index.matchExecutable("win32", "C:/Games/VALORANT/ShooterGame/Binaries/Win64/VALORANT-Win64-Shipping.exe")
                ?.name,
        ).toBe("Valorant");
    });

    it("finds games by store id, case-insensitively where stores are", () => {
        expect(index.byStore({ distributor: "steam", id: "427520" })?.name).toBe("Factorio");
        expect(index.byStore({ distributor: "epic", id: "9773AA1AA54F4F7B80E44BEF04986CEA" })?.name).toBe(
            "Obscure Thing",
        );
        expect(index.byStore({ distributor: "umu", id: "UMU-1" })?.name).toBe("Hades");
        expect(index.byStore({ distributor: "gog", id: "1" })).toBeUndefined();
        expect(index.byStore({ distributor: "xbox_pfn", id: "Microsoft.MinecraftUWP_8wekyb3d8bbwe" })?.name).toBe(
            "Minecraft",
        );
        expect(index.byStore({ distributor: "xbox_pfn", id: "Microsoft.MinecraftUWP" })?.name).toBe("Minecraft");
    });

    it("knows exclusions and non-games", () => {
        expect(index.isExcluded("C:/G/UnityCrashHandler64.exe")).toBe(true);
        expect(index.isExcluded("C:/G/_CommonRedist/vcredist_x64.exe")).toBe(true);
        expect(index.isExcluded("C:/G/game.exe")).toBe(false);
        // Patterns written for the file name match it anywhere.
        expect(index.isExcluded("C:/Games/Hades/unins000.exe")).toBe(true);
        expect(index.nonGame("win32", "C:/Program Files/Mozilla Firefox/firefox.exe")?.name).toBe("Firefox");
    });

    it("marks software and never offers it as a game to pick", () => {
        expect(index.byStore({ distributor: "steam", id: "431960" })).toMatchObject({ software: true });
        expect(index.matchExecutable("win32", "C:/S/wallpaper_engine/wallpaper64.exe")?.software).toBe(true);
        expect(index.game(0)?.software).toBe(false);
        expect(index.search("wallpaper")).toEqual([]);
    });

    it("searches names with exact and prefix matches first", () => {
        expect(index.search("hades").map((g) => g.name)).toEqual(["Hades", "Hades II"]);
        expect(index.search("craft").map((g) => g.name)).toEqual(["Minecraft"]);
        expect(index.search("  ")).toEqual([]);
        // Steam ids come along for cover art.
        expect(index.search("hades").map((g) => g.steamAppId)).toEqual([undefined, "1145360"]);
        expect(index.steamAppId(0)).toBe("427520");
    });

    it("loads a gzipped list from disk", async () => {
        const dir = await mkdtemp(path.join(tmpdir(), "aether-index-"));
        const file = path.join(dir, "detect-index.json.gz");
        await writeFile(file, gzipSync(JSON.stringify(SAMPLE_INDEX)));
        const loaded = await GameIndex.load(file);
        expect(loaded.size).toBe(SAMPLE_INDEX.games.length);
        expect(loaded.built).toBe("2026-12-04");
    });
});
