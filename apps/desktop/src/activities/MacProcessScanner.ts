/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { ProcessInfo } from "./types.js";

const run = promisify(execFile);

/** `ps` elapsed time (`[[dd-]hh:]mm:ss`) in milliseconds. */
export function parseElapsed(elapsed: string): number | undefined {
    const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(elapsed.trim());
    if (!match) return undefined;
    const [, days, hours, minutes, seconds] = match;
    return (((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

/** Parse `ps -axww -o pid=,ppid=,uid=,etime=,comm=` output. */
export function parsePs(output: string, uid: number, now: number, ownPid: number): ProcessInfo[] {
    const result: ProcessInfo[] = [];
    for (const line of output.split("\n")) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
        if (!match) continue;
        const [, pid, ppid, owner, etime, comm] = match;
        if (Number(owner) !== uid || Number(pid) === ownPid || !comm.startsWith("/")) continue;
        const elapsed = parseElapsed(etime);
        result.push({
            pid: Number(pid),
            ppid: Number(ppid),
            exePath: comm.trim(),
            args: [],
            ...(elapsed !== undefined ? { startedAt: now - elapsed } : {}),
        });
    }
    return result;
}

/** Lists the current user's processes on macOS with `ps` (full executable paths, no arguments). */
export class MacProcessScanner {
    public constructor(
        private readonly uid: number = process.getuid?.() ?? 0,
        private readonly ownPid: number = process.pid,
    ) {}

    public async scan(): Promise<ProcessInfo[]> {
        const { stdout } = await run("/bin/ps", ["-axww", "-o", "pid=,ppid=,uid=,etime=,comm="], {
            maxBuffer: 8 * 1024 * 1024,
        });
        return parsePs(stdout, this.uid, Date.now(), this.ownPid);
    }
}
