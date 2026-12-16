import { createHash } from "node:crypto";

import type { FlatpakApps } from "./FlatpakApps.js";
import type { GameIndex, IndexOs } from "./GameIndex.js";
import { normalisePath } from "./GameIndex.js";
import type { InstallDirIdentifier } from "./InstallDirIdentifier.js";
import type {
    DetectionOverrides,
    GameCandidate,
    GamePlatform,
    MatchSource,
    ProcessInfo,
    RunningGame,
    StoreRef,
} from "./types.js";
import { isWindowsAppPackage } from "./windowsAppPackages.js";

/** Anything that lists processes for the detector. */
export interface ProcessScanner {
    scan(): Promise<ProcessInfo[]>;
}

/** Discord scans every 5 seconds; so do we. */
export const SCAN_INTERVAL_MS = 5000;

/** Processes that carry a game's launcher environment but are runtime plumbing, never the game. */
const RUNTIME_PATH = /\/(steamlinuxruntime[^/]*|steam-runtime[^/]*|pressure-vessel|proton[^/]*|ubuntu12_\d+|linux64)\//;
const RUNTIME_NAMES = new Set([
    "reaper",
    "pv-adverb",
    "pv-bwrap",
    "srt-bwrap",
    "bwrap",
    "steam-runtime-launcher-service",
    "steam-launch-wrapper",
    "python3",
    "python",
    "sh",
    "bash",
    "dash",
    "env",
    "gamemoderun",
    "gamescope",
    "mangohud",
    "umu-run",
    "steam",
    "steamwebhelper",
]);
/** Paths that never hold games; skipped before any file-system lookups. */
const SYSTEM_PATH = /^(\/usr\/(s?bin|lib|libexec)\/|\/bin\/|\/sbin\/|\/opt\/google\/|\/snap\/core|c:\/windows\/)/i;
/** Folders that usually hold games; unrecognised programs inside them are offered as "Add it!" candidates. */
const GAME_FOLDER =
    /\/(games?|steamapps\/common|epic games|gog games|gog galaxy\/games|xboxgames|riot games|heroic|lutris|bottles\/bottles)\//i;

/** Result of one scan. */
export interface DetectionSnapshot {
    games: RunningGame[];
    candidates: GameCandidate[];
}

/** A program the list knows as software (an editor, a wallpaper or streaming app), not a game. */
const SOFTWARE = "software";
/** What a process is: a game, known software, or `null` for unknown. */
type Recognition = Identity | typeof SOFTWARE | null;

interface Identity {
    source: MatchSource;
    gameId?: string;
    name: string;
    store?: StoreRef;
}

/**
 * The key of a program by its path, for games added by hand or known only by their folder. A hash, not the path: keys
 * are saved in account data and are part of the activity sent to friends, and paths name the person's account.
 */
export function addedKey(exePath: string): string {
    return `exe:${createHash("sha256").update(normalisePath(exePath)).digest("hex").slice(0, 16)}`;
}

/** Map the current platform to the list's operating system name. */
export function indexOs(platform: NodeJS.Platform): IndexOs {
    return platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "linux";
}

/**
 * Turns process lists into running games. Identification, most certain first: launcher environment (Steam's
 * `SteamAppId`, umu's `GAMEID`), store files in the install folder, the game list by executable, games the user added.
 * Everything else that looks like a game becomes a candidate the user can add.
 */
export class GameDetector {
    private readonly identities = new Map<string, Recognition>();
    private last: DetectionSnapshot = { games: [], candidates: [] };

    public constructor(
        private readonly scanner: ProcessScanner,
        private readonly index: GameIndex | undefined,
        private readonly installDirs: InstallDirIdentifier,
        private overrides: DetectionOverrides,
        private readonly os: IndexOs = indexOs(process.platform),
        private readonly flatpaks?: FlatpakApps,
    ) {}

    public setOverrides(overrides: DetectionOverrides): void {
        this.overrides = overrides;
        this.identities.clear();
    }

    public get snapshot(): DetectionSnapshot {
        return this.last;
    }

    /** Scan once. Returns the new snapshot and whether it differs from the previous one. */
    public async detect(): Promise<{ snapshot: DetectionSnapshot; changed: boolean }> {
        const processes = await this.scanner.scan();
        const byPid = new Map(processes.map((p) => [p.pid, p]));
        const groups = new Map<string, { identity: Identity; members: ProcessInfo[] }>();
        const candidates: GameCandidate[] = [];
        const disabled = new Set(this.overrides.disabled);

        for (const proc of processes) {
            const identity = await this.identify(proc);
            // Known software is neither a game nor something to offer as one.
            if (identity === SOFTWARE) continue;
            if (identity === null) {
                const candidate = this.candidate(proc, byPid);
                if (candidate) candidates.push(candidate);
                continue;
            }
            const key =
                identity.gameId ??
                (identity.store ? `${identity.store.distributor}:${identity.store.id}` : addedKey(proc.exePath));
            if (disabled.has(key)) continue;
            const group = groups.get(key);
            if (group) group.members.push(proc);
            else groups.set(key, { identity, members: [proc] });
        }

        const games: RunningGame[] = [];
        for (const [key, { identity, members }] of groups) {
            const main = pickMainProcess(members);
            const startedAt = Math.min(...members.map((m) => m.startedAt ?? Date.now()));
            games.push({
                key,
                ...(identity.gameId ? { gameId: identity.gameId } : {}),
                name: this.overrides.renamed[key] ?? identity.name,
                pid: main.pid,
                exePath: main.exePath,
                startedAt,
                platform: platformOf(main, byPid, identity.store),
                source: identity.source,
                ...(identity.store ? { store: identity.store } : {}),
            });
        }
        games.sort((a, b) => a.startedAt - b.startedAt || a.key.localeCompare(b.key));
        candidates.sort((a, b) => a.pid - b.pid);
        const snapshot = { games, candidates };
        const changed = fingerprint(snapshot) !== fingerprint(this.last);
        this.last = snapshot;
        return { snapshot, changed };
    }

    /** `null` = not a game we know. Cached per executable, environment and arguments. */
    private async identify(proc: ProcessInfo): Promise<Recognition> {
        const added = this.overrides.added[addedKey(proc.exePath)];
        if (added) return { source: "user", name: added };

        // Steam and umu set these for every process of a launched game, runtime wrappers included, so the game shows
        // from the moment it starts; pickMainProcess() later reports the game's own process.
        const fromEnv = this.fromEnvironment(proc);
        if (fromEnv) return fromEnv;
        if (isRuntime(proc) || SYSTEM_PATH.test(normalisePath(proc.exePath))) return null;
        if (this.index?.isExcluded(proc.exePath) || this.index?.nonGame(this.os, proc.exePath)) return null;

        const cacheKey = `${normalisePath(proc.exePath)}\0${proc.args.join(" ")}`;
        if (this.identities.has(cacheKey)) return this.identities.get(cacheKey)!;
        const identity = (await this.fromFlatpak(proc)) ?? (await this.fromInstallDir(proc)) ?? this.fromIndex(proc);
        this.identities.set(cacheKey, identity);
        return identity;
    }

    private fromEnvironment(proc: ProcessInfo): Recognition {
        const env = proc.env;
        if (!env) return null;
        const steamId = [env.SteamAppId, env.SteamGameId, env.STEAM_COMPAT_APP_ID].find(
            (v) => v && /^[1-9]\d*$/.test(v),
        );
        if (steamId) return this.fromStore({ distributor: "steam", id: steamId }, "launcher-env");
        const umu = env.GAMEID ?? env.UMU_ID;
        if (umu && /^umu-/i.test(umu)) {
            const viaUmu = this.fromStore({ distributor: "umu", id: umu }, "launcher-env");
            if (viaUmu) return viaUmu;
        }
        return null;
    }

    private fromStore(store: StoreRef, source: MatchSource, storeName?: string): Recognition {
        // Game lists built from store catalogues also carry Windows' own apps (Movies & TV, Calculator, the Xbox app).
        if (store.distributor === "xbox_pfn" && isWindowsAppPackage(store.id)) return SOFTWARE;
        const known = this.index?.byStore(store);
        if (known?.software) return SOFTWARE;
        if (known) return { source, gameId: known.id, name: known.name, store };
        if (store.distributor === "steam")
            return { source, gameId: `steam:${store.id}`, name: storeName ?? `Steam app ${store.id}`, store };
        return storeName ? { source, name: storeName, store } : null;
    }

    /**
     * A Flatpak app names itself by its id. One whose desktop entry does not call it a game is an app (a browser, a
     * chat client) whose program name only happens to match a game's, such as Zen Browser's `zen`. Wine programs run
     * by a Flatpak (Bottles) and games launched by Steam are told apart by other means.
     */
    private async fromFlatpak(proc: ProcessInfo): Promise<Recognition> {
        if (!proc.flatpakId || proc.wine || !this.flatpaks) return null;
        return (await this.flatpaks.isGame(proc.flatpakId).catch(() => undefined)) === false ? SOFTWARE : null;
    }

    private async fromInstallDir(proc: ProcessInfo): Promise<Recognition> {
        // Only paths this machine can read: drive paths on Windows, absolute paths elsewhere. Wine's `C:/…` paths on
        // Linux live inside a prefix we cannot resolve here, so they go to the index instead.
        const path = proc.exePath;
        const readable = this.os === "win32" ? /^[a-z]:[\\/]/i.test(path) : path.startsWith("/");
        if (!readable) return null;
        const match = await this.installDirs.identify(path).catch(() => null);
        if (!match) return null;
        const recognised = this.fromStore(match.store, "install-dir", match.name);
        // A Microsoft Store package names itself by its package. One the list does not know as a game is an app, often
        // left running in the background, so its file name is not looked up in the list either.
        if (
            recognised === null &&
            match.store.distributor === "xbox_pfn" &&
            /\/windowsapps\//i.test(match.installDir)
        ) {
            return SOFTWARE;
        }
        return recognised;
    }

    private fromIndex(proc: ProcessInfo): Recognition {
        const game = this.index?.matchExecutable(proc.wine ? "win32" : this.os, proc.exePath, proc.args);
        if (game?.software) return SOFTWARE;
        return game ? { source: "index", gameId: game.id, name: game.name } : null;
    }

    private candidate(proc: ProcessInfo, byPid: Map<number, ProcessInfo>): GameCandidate | null {
        const path = normalisePath(proc.exePath);
        if (isRuntime(proc) || SYSTEM_PATH.test(path)) return null;
        if (this.index?.isExcluded(proc.exePath) || this.index?.nonGame(this.os, proc.exePath)) return null;
        if (!proc.wine && !GAME_FOLDER.test(path)) return null;
        const base = proc.exePath.replace(/\\/g, "/").split("/").pop() ?? proc.exePath;
        return {
            pid: proc.pid,
            key: addedKey(proc.exePath),
            name: base.replace(/\.exe$/i, ""),
            exePath: proc.exePath,
            platform: platformOf(proc, byPid),
        };
    }
}

function isRuntime(proc: ProcessInfo): boolean {
    const path = normalisePath(proc.hostPath ?? proc.exePath);
    const base = path.slice(path.lastIndexOf("/") + 1);
    return !proc.wine && (RUNTIME_NAMES.has(base) || RUNTIME_PATH.test(path));
}

/** The process to stream and to report: a Wine game, else a non-runtime process, else the oldest. */
function pickMainProcess(members: ProcessInfo[]): ProcessInfo {
    const ranked = [...members].sort((a, b) => rank(a) - rank(b) || (a.startedAt ?? 0) - (b.startedAt ?? 0));
    return ranked[0];
}

function rank(proc: ProcessInfo): number {
    if (proc.wine) return 0;
    if (!isRuntime(proc)) return 1;
    return 2;
}

/** Where the game was launched from, judged by its store, path, sandbox and parent processes. */
function platformOf(proc: ProcessInfo, byPid: Map<number, ProcessInfo>, store?: StoreRef): GamePlatform {
    const chain: string[] = [];
    let cursor: ProcessInfo | undefined = proc;
    for (let depth = 0; cursor && depth < 10; depth++) {
        chain.push(`${normalisePath(cursor.exePath)} ${cursor.args.join(" ").toLowerCase()}`);
        cursor = cursor.ppid ? byPid.get(cursor.ppid) : undefined;
    }
    const lineage = chain.join("\n");
    const path = normalisePath(proc.exePath);
    if (/heroic/.test(lineage)) return "heroic";
    if (/lutris/.test(lineage)) return "lutris";
    if (/bottles/.test(lineage) || /\/bottles\/bottles\//.test(path)) return "bottles";
    if (store?.distributor === "steam" || /steamapps\//.test(path) || proc.env?.SteamAppId)
        return proc.wine ? "proton" : "steam";
    if (proc.flatpak) return "flatpak";
    if (store?.distributor === "epic") return "epic";
    if (store?.distributor === "gog") return "gog";
    if (store?.distributor === "xbox_pfn") return "xbox";
    if (/battle\.net/.test(path)) return "battlenet";
    if (proc.wine) return "wine";
    return "native";
}

function fingerprint(s: DetectionSnapshot): string {
    return JSON.stringify([
        s.games.map((g) => [g.key, g.pid, g.name, g.platform]),
        s.candidates.map((c) => [c.pid, c.exePath]),
    ]);
}
