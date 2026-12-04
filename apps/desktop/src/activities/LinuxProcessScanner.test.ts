/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LinuxProcessScanner, wineToUnixPath } from "./LinuxProcessScanner.js";

/** Write a fake /proc/<pid>. */
async function fakeProcess(
    root: string,
    pid: number,
    opts: { exe: string; argv: string[]; env?: Record<string, string>; ppid?: number; startTicks?: number },
): Promise<void> {
    const dir = path.join(root, String(pid));
    await mkdir(dir, { recursive: true });
    await symlink(opts.exe, path.join(dir, "exe"));
    await writeFile(path.join(dir, "cmdline"), opts.argv.join("\0") + "\0");
    await writeFile(
        path.join(dir, "environ"),
        Object.entries(opts.env ?? {})
            .map(([k, v]) => `${k}=${v}`)
            .join("\0"),
    );
    const fields = ["S", String(opts.ppid ?? 1), ...Array(17).fill("0"), String(opts.startTicks ?? 500)];
    await writeFile(path.join(dir, "stat"), `${pid} (a (weird) name) ${fields.join(" ")} 0 0\n`);
}

describe("LinuxProcessScanner", () => {
    let root: string;
    beforeEach(async () => {
        root = await mkdtemp(path.join(tmpdir(), "aether-proc-"));
        await writeFile(path.join(root, "stat"), "cpu 1 2 3\nbtime 1700000000\n");
    });
    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it("reads native processes with start time, arguments and launcher environment", async () => {
        await fakeProcess(root, 100, {
            exe: "/home/a/.steam/steam/steamapps/common/Factorio/bin/x64/factorio",
            argv: ["./factorio", "--fullscreen"],
            env: { SteamAppId: "427520", HOME: "/home/a" },
            ppid: 42,
            startTicks: 1000,
        });
        const [p] = await new LinuxProcessScanner(root, -1, 1).scan();
        expect(p).toMatchObject({
            pid: 100,
            ppid: 42,
            exePath: "/home/a/.steam/steam/steamapps/common/Factorio/bin/x64/factorio",
            args: ["--fullscreen"],
            env: { SteamAppId: "427520" },
            startedAt: 1700000000000 + 10000,
        });
        expect(p.wine).toBeUndefined();
    });

    it("unwraps Wine and Proton to the Windows program", async () => {
        await fakeProcess(root, 200, {
            exe: "/home/a/.steam/steam/steamapps/common/Proton 9.0/files/bin/wine64-preloader",
            argv: ["Z:\\home\\a\\Games\\Hades\\x64\\Hades.exe", "-vulkan"],
            env: { STEAM_COMPAT_APP_ID: "1145360", GAMEID: "umu-1145360", STORE: "none" },
        });
        await fakeProcess(root, 201, {
            exe: "/usr/bin/wine64-preloader",
            argv: ["C:\\windows\\system32\\services.exe"],
        });
        const procs = await new LinuxProcessScanner(root, -1, 1).scan();
        expect(procs).toHaveLength(1);
        expect(procs[0]).toMatchObject({
            exePath: "/home/a/Games/Hades/x64/Hades.exe",
            args: ["-vulkan"],
            wine: true,
            env: { STEAM_COMPAT_APP_ID: "1145360", GAMEID: "umu-1145360", STORE: "none" },
        });
    });

    it("marks Flatpak processes and skips itself and kernel threads", async () => {
        await fakeProcess(root, 300, {
            exe: "/app/bin/game",
            argv: ["/app/bin/game"],
            env: { FLATPAK_ID: "org.x.Game" },
        });
        await fakeProcess(root, 301, { exe: "/opt/aether/aether", argv: ["aether"] });
        await mkdir(path.join(root, "302"));
        await writeFile(
            path.join(root, "302", "stat"),
            "302 (kworker) S 2 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 9 0 0\n",
        );
        const procs = await new LinuxProcessScanner(root, -1, 301).scan();
        expect(procs.map((p) => p.pid)).toEqual([300]);
        expect(procs[0].flatpak).toBe(true);
    });

    it("forgets processes that exited", async () => {
        const scanner = new LinuxProcessScanner(root, -1, 1);
        await fakeProcess(root, 400, { exe: "/usr/bin/game", argv: ["game"] });
        expect(await scanner.scan()).toHaveLength(1);
        await rm(path.join(root, "400"), { recursive: true });
        expect(await scanner.scan()).toHaveLength(0);
    });

    it("converts Wine drive paths", () => {
        expect(wineToUnixPath("Z:\\home\\a\\x.exe")).toBe("/home/a/x.exe");
        expect(wineToUnixPath("C:\\Program Files\\X\\x.exe")).toBe("C:/Program Files/X/x.exe");
    });
});
