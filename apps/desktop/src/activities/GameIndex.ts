/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

import type { StoreRef } from "./types.js";

/** Operating systems the list has executable names for. */
export type IndexOs = "win32" | "linux" | "darwin";

/** On-disk format of the game list (version 1); see `ourlist/tools/build_index.py` in the activity study. */
export interface GameIndexData {
    v: 1;
    built: string;
    /**
     * `[canonical id, name, flags]`; flag 1 = popular, flag 2 = software (an app sold on Steam, such as an editor or a
     * wallpaper app, never shown as Playing). The position is the game's index.
     */
    games: [string, string, number][];
    /** Lower-case executable file name → `[game index, parent folder or "", required arguments or ""]`. */
    exe: Partial<Record<IndexOs, Record<string, [number, string, string][]>>>;
    /** Store → store id → game index. `epic` and `xbox_pfn` ids are lower case. */
    sku: Partial<Record<StoreRef["distributor"], Record<string, number>>>;
    nonGames: { id: string; name: string; executables: { os: string; name: string }[] }[];
    exclusions: { executables: string[]; patterns: string[] };
}

/** A game from the list. */
export interface IndexedGame {
    index: number;
    id: string;
    name: string;
    popular: boolean;
    /** Not a game but software the list knows (editors, wallpaper and streaming apps): never shown as Playing. */
    software: boolean;
}

/** A search result: the game and, where the list knows it, its Steam app id (used for cover art). */
export interface GameSearchHit extends IndexedGame {
    steamAppId?: string;
}

const UNREAL_SHIPPING = /^(.*)-(?:win64|win32|wingdk|egs|gdk|uwp|linux|linuxarm64)-shipping(\.exe)?$/;
const CASE_INSENSITIVE_STORES = new Set<StoreRef["distributor"]>(["epic", "xbox_pfn", "umu"]);

/** Lower-case, path separators normalised to `/`. */
export function normalisePath(path: string): string {
    return path.replace(/\\/g, "/").toLowerCase();
}

/** Folder names above the file, nearest first. */
function ancestors(path: string, depth: number): string[] {
    const parts = normalisePath(path).split("/").filter(Boolean);
    return parts.slice(Math.max(0, parts.length - 1 - depth), parts.length - 1).reverse();
}

/** Lower-case letters and digits only, for name search and comparison. */
export function searchKey(name: string): string {
    return name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[̀-ͯ™®©]/g, "")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

/**
 * The game list Aether ships: executable names, store ids and names for the games it can recognise.
 * Lookups are cheap (hash maps); the whole list is parsed once.
 */
export class GameIndex {
    private readonly exclusionNames: Set<string>;
    private readonly exclusionPatterns: RegExp[];
    private readonly nonGameNames = new Map<string, { id: string; name: string }>();
    private searchKeys?: string[];
    private xboxNames?: Map<string, number>;
    private steamIds?: Map<number, string>;

    public constructor(private readonly data: GameIndexData) {
        this.exclusionNames = new Set(data.exclusions.executables.map((e) => e.toLowerCase()));
        this.exclusionPatterns = data.exclusions.patterns.flatMap((p) => {
            try {
                return [new RegExp(p, "i")];
            } catch {
                return [];
            }
        });
        for (const nonGame of data.nonGames) {
            for (const exe of nonGame.executables) {
                this.nonGameNames.set(`${exe.os}:${exe.name.toLowerCase()}`, { id: nonGame.id, name: nonGame.name });
            }
        }
    }

    /** Read a list written by the study's build script, gzipped or plain. */
    public static async load(path: string): Promise<GameIndex> {
        const raw = await readFile(path);
        const text = (path.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8");
        const data = JSON.parse(text) as GameIndexData;
        if (data.v !== 1 || !Array.isArray(data.games)) throw new Error("Unsupported game list format");
        return new GameIndex(data);
    }

    /** Number of games in the list. */
    public get size(): number {
        return this.data.games.length;
    }

    /** Date the list was built (YYYY-MM-DD). */
    public get built(): string {
        return this.data.built;
    }

    public game(index: number): IndexedGame | undefined {
        const row = this.data.games[index];
        return row
            ? { index, id: row[0], name: row[1], popular: (row[2] & 1) === 1, software: (row[2] & 2) === 2 }
            : undefined;
    }

    /** Find a game by its canonical id (linear; used rarely, e.g. for favourites). */
    public gameById(id: string): IndexedGame | undefined {
        const index = this.data.games.findIndex((row) => row[0] === id);
        return index < 0 ? undefined : this.game(index);
    }

    /** Find a game by a store id reported on this machine. */
    public byStore(ref: StoreRef): IndexedGame | undefined {
        const table = this.data.sku[ref.distributor];
        if (!table) return undefined;
        const id = CASE_INSENSITIVE_STORES.has(ref.distributor) ? ref.id.toLowerCase() : ref.id;
        let index: number | undefined = table[id];
        // XboxGames installs only record the package name, not the publisher hash of the family name.
        if (index === undefined && ref.distributor === "xbox_pfn" && !id.includes("_")) {
            this.xboxNames ??= new Map(
                Object.entries(table).map(([pfn, i]) => [pfn.slice(0, pfn.lastIndexOf("_")), i]),
            );
            index = this.xboxNames.get(id);
        }
        return index === undefined ? undefined : this.game(index);
    }

    /** The process is on the exclusion list (installers, crash reporters, launchers' helpers). */
    public isExcluded(exePath: string): boolean {
        const path = normalisePath(exePath);
        const base = path.slice(path.lastIndexOf("/") + 1);
        // Patterns are written for the file name or for folders inside the game (`(^|/)redist/`), so both are tried.
        return this.exclusionNames.has(base) || this.exclusionPatterns.some((p) => p.test(path) || p.test(base));
    }

    /** A known non-game (browsers and similar), which must never show as Playing. */
    public nonGame(os: IndexOs, exePath: string): { id: string; name: string } | undefined {
        const path = normalisePath(exePath);
        return this.nonGameNames.get(`${os}:${path.slice(path.lastIndexOf("/") + 1)}`);
    }

    /**
     * Match a process by executable. An entry with a folder name only matches when the process sits in a folder of
     * that name; entries with required arguments only match when the command line contains them. Unreal Engine games
     * run as `X-Win64-Shipping.exe` after the `X.exe` bootstrap exits, so that name is also looked up as `X.exe`.
     */
    public matchExecutable(os: IndexOs, exePath: string, args: readonly string[] = []): IndexedGame | undefined {
        const table = this.data.exe[os];
        if (!table) return undefined;
        const path = normalisePath(exePath);
        const base = path.slice(path.lastIndexOf("/") + 1);
        const commandLine = args.join(" ").toLowerCase();
        const direct = this.pick(table[base], ancestors(path, 1), commandLine);
        if (direct !== undefined) return this.game(direct);
        const unreal = UNREAL_SHIPPING.exec(base);
        if (unreal) {
            const bootstrap = unreal[1] + (unreal[2] ?? "");
            const viaBootstrap = this.pick(table[bootstrap], ancestors(path, 5), commandLine);
            if (viaBootstrap !== undefined) return this.game(viaBootstrap);
        }
        return undefined;
    }

    private pick(
        entries: [number, string, string][] | undefined,
        folders: string[],
        commandLine: string,
    ): number | undefined {
        if (!entries) return undefined;
        let bare: number | undefined;
        for (const [index, parent, requiredArgs] of entries) {
            if (requiredArgs && !commandLine.includes(requiredArgs.toLowerCase())) continue;
            if (parent === "") {
                bare ??= index;
            } else if (folders.includes(parent)) {
                return index;
            }
        }
        return bare;
    }

    /**
     * Search names for the favourite-games picker: prefix matches first, then word and substring matches, popular
     * games before obscure ones.
     */
    /** The game's Steam app id, if the list has one (the first, for games sold as several apps). */
    public steamAppId(index: number): string | undefined {
        if (!this.steamIds) {
            this.steamIds = new Map();
            for (const [appId, i] of Object.entries(this.data.sku.steam ?? {})) {
                if (!this.steamIds.has(i)) this.steamIds.set(i, appId);
            }
        }
        return this.steamIds.get(index);
    }

    public search(query: string, limit = 20): GameSearchHit[] {
        const key = searchKey(query);
        if (!key) return [];
        this.searchKeys ??= this.data.games.map((row) => searchKey(row[1]));
        const scored: { index: number; score: number }[] = [];
        for (let i = 0; i < this.searchKeys.length; i++) {
            // Software is not offered as a favourite game.
            if ((this.data.games[i][2] & 2) === 2) continue;
            const name = this.searchKeys[i];
            let score: number;
            if (name === key) score = 0;
            else if (name.startsWith(key)) score = 1;
            else if (name.includes(` ${key}`)) score = 2;
            else if (name.includes(key)) score = 3;
            else continue;
            if ((this.data.games[i][2] & 1) !== 1) score += 4;
            scored.push({ index: i, score });
        }
        scored.sort((a, b) => a.score - b.score || this.searchKeys![a.index].length - this.searchKeys![b.index].length);
        return scored.slice(0, limit).map((s) => {
            const steamAppId = this.steamAppId(s.index);
            return { ...this.game(s.index)!, ...(steamAppId ? { steamAppId } : {}) };
        });
    }
}
