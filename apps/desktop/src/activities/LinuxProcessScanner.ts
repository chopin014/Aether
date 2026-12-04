/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { readdir, readFile, readlink, stat } from "node:fs/promises";

import { GAME_ENV_KEYS, type GameEnvKey, type ProcessInfo } from "./types.js";

/** Host binaries that run Windows programs; the real program is in their command line. */
const WINE_HOSTS = new Set(["wine-preloader", "wine64-preloader", "wine", "wine64", "wine-pthread"]);
/** Wine/Proton plumbing that is never a game. */
const WINE_PLUMBING = new Set([
    "wineserver",
    "services.exe",
    "winedevice.exe",
    "plugplay.exe",
    "explorer.exe",
    "rpcss.exe",
    "svchost.exe",
    "tabtip.exe",
    "conhost.exe",
    "start.exe",
    "steam.exe",
    "steamwebhelper.exe",
    "winedbg.exe",
    "rundll32.exe",
]);
/** Clock ticks per second used by `/proc/<pid>/stat` (USER_HZ; 100 on every mainstream Linux). */
const USER_HZ = 100;

interface CacheEntry {
    startTicks: string;
    info: ProcessInfo | null;
}

/** Turn a Wine path (`Z:\home\a\game.exe`, `C:\Games\x.exe`) into the form used for matching. */
export function wineToUnixPath(path: string): string {
    const forward = path.replace(/\\/g, "/");
    return /^z:\//i.test(forward) ? forward.slice(2) : forward;
}

/** Split `/proc/<pid>/cmdline` or `environ` content on NUL bytes. */
function splitNul(content: string): string[] {
    return content.split("\0").filter((part) => part.length > 0);
}

/**
 * Lists the current user's processes from `/proc`. Process details are read once per process and cached by start
 * time, so a scan of an idle desktop is a directory listing plus one small read per process.
 */
export class LinuxProcessScanner {
    private readonly cache = new Map<number, CacheEntry>();
    private bootTimeMs?: number;

    public constructor(
        private readonly procRoot = "/proc",
        private readonly uid: number = process.getuid?.() ?? -1,
        private readonly ownPid: number = process.pid,
    ) {}

    public async scan(): Promise<ProcessInfo[]> {
        this.bootTimeMs ??= await this.readBootTime();
        const names = await readdir(this.procRoot);
        const seen = new Set<number>();
        const result: ProcessInfo[] = [];
        await Promise.all(
            names.map(async (name) => {
                if (!/^\d+$/.test(name)) return;
                const pid = Number(name);
                if (pid === this.ownPid) return;
                const info = await this.read(pid).catch(() => null);
                if (info === undefined) return;
                seen.add(pid);
                if (info) result.push(info);
            }),
        );
        for (const pid of this.cache.keys()) if (!seen.has(pid)) this.cache.delete(pid);
        return result.sort((a, b) => a.pid - b.pid);
    }

    /** `undefined` = not ours or gone; `null` = ours but not interesting (kernel thread, no executable). */
    private async read(pid: number): Promise<ProcessInfo | null | undefined> {
        const dir = `${this.procRoot}/${pid}`;
        const statLine = await readFile(`${dir}/stat`, "utf8");
        // The command name in field 2 may contain spaces and parentheses; fields after it start at the last ')'.
        const fields = statLine.slice(statLine.lastIndexOf(")") + 2).split(" ");
        const ppid = Number(fields[1]);
        const startTicks = fields[19] ?? "";
        const cached = this.cache.get(pid);
        if (cached && cached.startTicks === startTicks) return cached.info;

        if (this.uid >= 0 && (await stat(dir)).uid !== this.uid) return undefined;
        const info = await this.describe(dir, pid, ppid, startTicks).catch(() => null);
        this.cache.set(pid, { startTicks, info });
        return info;
    }

    private async describe(dir: string, pid: number, ppid: number, startTicks: string): Promise<ProcessInfo | null> {
        const hostPath = await readlink(`${dir}/exe`).catch(() => "");
        if (!hostPath) return null;
        const argv = splitNul(await readFile(`${dir}/cmdline`, "utf8").catch(() => ""));
        const envPairs = splitNul(await readFile(`${dir}/environ`, "utf8").catch(() => ""));
        const env: Partial<Record<GameEnvKey, string>> = {};
        let flatpak = false;
        for (const pair of envPairs) {
            const eq = pair.indexOf("=");
            if (eq <= 0) continue;
            const key = pair.slice(0, eq);
            if ((GAME_ENV_KEYS as readonly string[]).includes(key)) env[key as GameEnvKey] = pair.slice(eq + 1);
            else if (key === "FLATPAK_ID") flatpak = true;
        }

        const hostBase = hostPath.slice(hostPath.lastIndexOf("/") + 1);
        const startedAt =
            this.bootTimeMs !== undefined && startTicks
                ? this.bootTimeMs + (Number(startTicks) / USER_HZ) * 1000
                : undefined;
        const base: Omit<ProcessInfo, "exePath" | "args"> = {
            pid,
            ppid: Number.isFinite(ppid) ? ppid : undefined,
            startedAt,
            ...(Object.keys(env).length > 0 ? { env } : {}),
            ...(flatpak ? { flatpak } : {}),
        };

        const wineHost = WINE_HOSTS.has(hostBase) || /\/(proton|files|dist)\/bin\/wine/.test(hostPath);
        const exeArg = argv.findIndex((arg) => /\.exe$/i.test(arg));
        if (wineHost || (exeArg === 0 && /\.exe$/i.test(argv[0] ?? ""))) {
            if (exeArg < 0) return null;
            const exePath = wineToUnixPath(argv[exeArg]);
            const exeBase = exePath.slice(exePath.lastIndexOf("/") + 1).toLowerCase();
            if (WINE_PLUMBING.has(exeBase)) return null;
            return { ...base, exePath, hostPath, args: argv.slice(exeArg + 1), wine: true };
        }
        return { ...base, exePath: hostPath.replace(/ \(deleted\)$/, ""), args: argv.slice(1) };
    }

    private async readBootTime(): Promise<number | undefined> {
        const content = await readFile(`${this.procRoot}/stat`, "utf8").catch(() => "");
        const match = /^btime (\d+)$/m.exec(content);
        return match ? Number(match[1]) * 1000 : undefined;
    }
}
