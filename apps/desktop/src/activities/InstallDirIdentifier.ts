/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { readdir, readFile } from "node:fs/promises";

import type { StoreRef } from "./types.js";

/** A game identified by the files its store left in the install folder. */
export interface InstallDirMatch {
    store: StoreRef;
    /** Name the store recorded for the game. */
    name?: string;
    /** The install folder (forward slashes). */
    installDir: string;
}

/** How far above the executable to look for store files. Games nest binaries a few folders deep. */
const MAX_DEPTH = 6;
/** Re-read a Steam library at most this often when a folder is missing from it. */
const STEAM_REREAD_MS = 30_000;
/** `Name_Version_Architecture_ResourceId_PublisherId` folders under `WindowsApps`. */
const PACKAGE_FULL_NAME = /\/windowsapps\/([^/_]+)_[^/_]+_[^/_]*_[^/_]*_([a-z0-9]{13})\//i;

/** Minimal parser for Valve's KeyValues text (`"key" "value"` pairs and `{ }` blocks). */
export function parseVdf(text: string): Record<string, unknown> {
    const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}]/g) ?? [];
    let i = 0;
    const block = (): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        while (i < tokens.length) {
            const token = tokens[i++];
            if (token === "}") return out;
            if (token === "{") continue;
            const key = token.slice(1, -1).replace(/\\(.)/g, "$1");
            const next = tokens[i++];
            if (next === "{") out[key] = block();
            else if (next !== undefined) out[key] = next.slice(1, -1).replace(/\\(.)/g, "$1");
        }
        return out;
    };
    return block();
}

/**
 * Identify games from store files near the executable, the way each store's own client does. Works the same on
 * Windows and Linux (Steam, Proton, Heroic, Lutris, GOG installers), needs no store to be running, and caches what it
 * reads per folder.
 */
export class InstallDirIdentifier {
    /** steamapps folder → lower-case install folder name → app. */
    private readonly steamLibraries = new Map<
        string,
        { readAt: number; apps: Promise<Map<string, { appid: string; name?: string }>> }
    >();
    private readonly folderResults = new Map<string, Promise<InstallDirMatch | null>>();

    /** Look for store files above `exePath`. Results are cached per folder; call {@link forget} after installs. */
    public async identify(exePath: string): Promise<InstallDirMatch | null> {
        const path = exePath.replace(/\\/g, "/");
        const lower = path.toLowerCase();

        const steam = /^(.*\/steamapps)\/common\/([^/]+)\//i.exec(path);
        if (steam) {
            let app = (await this.steamLibrary(steam[1])).get(steam[2].toLowerCase());
            // A game installed after the library was read is missing from the cache; re-read, at most every 30 s.
            if (!app && Date.now() - (this.steamLibraries.get(steam[1])?.readAt ?? 0) > STEAM_REREAD_MS) {
                this.steamLibraries.delete(steam[1]);
                app = (await this.steamLibrary(steam[1])).get(steam[2].toLowerCase());
            }
            if (app) {
                return {
                    store: { distributor: "steam", id: app.appid },
                    name: app.name,
                    installDir: `${steam[1]}/common/${steam[2]}`,
                };
            }
        }

        const pkg = PACKAGE_FULL_NAME.exec(lower);
        if (pkg) {
            const start = lower.indexOf("/windowsapps/") + "/windowsapps/".length;
            return {
                store: { distributor: "xbox_pfn", id: `${pkg[1]}_${pkg[2]}` },
                installDir: path.slice(0, path.indexOf("/", start)),
            };
        }

        const parts = path.split("/");
        for (let depth = 1; depth <= MAX_DEPTH && parts.length - depth > 1; depth++) {
            const dir = parts.slice(0, parts.length - depth).join("/");
            const match = await this.folder(dir);
            if (match) return match;
        }
        return null;
    }

    /** Drop cached folder results (for example after the user installs a game). */
    public forget(): void {
        this.folderResults.clear();
        this.steamLibraries.clear();
    }

    private folder(dir: string): Promise<InstallDirMatch | null> {
        let result = this.folderResults.get(dir);
        if (!result) {
            result = this.readFolder(dir).catch(() => null);
            this.folderResults.set(dir, result);
        }
        return result;
    }

    private async readFolder(dir: string): Promise<InstallDirMatch | null> {
        const names = await readdir(dir);
        const gog = names.find((n) => /^goggame-\d+\.info$/i.test(n));
        if (gog) {
            const info = JSON.parse(await readFile(`${dir}/${gog}`, "utf8")) as {
                gameId?: string;
                rootGameId?: string;
                name?: string;
            };
            const id = info.rootGameId ?? info.gameId ?? /\d+/.exec(gog)![0];
            return { store: { distributor: "gog", id: String(id) }, name: info.name, installDir: dir };
        }
        if (names.includes(".egstore")) {
            const manifests = (await readdir(`${dir}/.egstore`)).filter((n) => n.toLowerCase().endsWith(".mancpn"));
            for (const manifest of manifests) {
                const m = JSON.parse(await readFile(`${dir}/.egstore/${manifest}`, "utf8")) as {
                    CatalogNamespace?: string;
                    AppName?: string;
                };
                if (m.CatalogNamespace) {
                    return { store: { distributor: "epic", id: m.CatalogNamespace }, name: m.AppName, installDir: dir };
                }
            }
        }
        const appx = names.find((n) => n.toLowerCase() === "appxmanifest.xml");
        if (appx) {
            const xml = await readFile(`${dir}/${appx}`, "utf8");
            const identity = /<Identity\b[^>]*\bName="([^"]+)"/.exec(xml);
            const display = /<DisplayName>([^<]+)<\/DisplayName>/.exec(xml);
            if (identity) {
                return {
                    store: { distributor: "xbox_pfn", id: identity[1] },
                    name: display && !display[1].startsWith("ms-resource:") ? display[1] : undefined,
                    installDir: dir,
                };
            }
        }
        return null;
    }

    private steamLibrary(steamapps: string): Promise<Map<string, { appid: string; name?: string }>> {
        let library = this.steamLibraries.get(steamapps);
        if (!library) {
            library = { readAt: Date.now(), apps: this.readSteamLibrary(steamapps).catch(() => new Map()) };
            this.steamLibraries.set(steamapps, library);
        }
        return library.apps;
    }

    private async readSteamLibrary(steamapps: string): Promise<Map<string, { appid: string; name?: string }>> {
        const map = new Map<string, { appid: string; name?: string }>();
        const manifests = (await readdir(steamapps)).filter((n) => /^appmanifest_\d+\.acf$/i.test(n));
        await Promise.all(
            manifests.map(async (file) => {
                const vdf = parseVdf(await readFile(`${steamapps}/${file}`, "utf8"));
                const state = vdf.AppState as Record<string, string> | undefined;
                if (state?.appid && state.installdir) {
                    map.set(state.installdir.toLowerCase(), { appid: state.appid, name: state.name });
                }
            }),
        );
        return map;
    }
}
