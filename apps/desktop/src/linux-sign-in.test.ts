import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerAppImageDesktopEntry, registerLinuxSignInHandler } from "./appimage-desktop-entry.js";

describe.skipIf(process.platform !== "linux")("Linux sign-in handler", () => {
    let home: string;
    const scheme = "im.aetherspace.desktop";

    beforeEach(async () => {
        home = await mkdtemp(path.join(tmpdir(), "aether login "));
        vi.stubEnv("HOME", home);
        vi.stubEnv("XDG_DATA_HOME", path.join(home, "share"));
        vi.stubEnv("XDG_CONFIG_HOME", path.join(home, "config"));
        vi.stubEnv("XDG_CACHE_HOME", path.join(home, "cache"));
        vi.stubEnv("XDG_DATA_DIRS", path.join(home, "system-share"));
        vi.stubEnv("XDG_CONFIG_DIRS", path.join(home, "system-config"));
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await rm(home, { recursive: true, force: true });
    });

    it.for([
        ["OIDC", "/vector/webapp/?no_universal_links=true#code=test&state=abc%3Aelement-desktop-ssoid%3A123"],
        ["SSO", "//vector/webapp/?loginToken=fake%2Btoken&element-desktop-ssoid=123"],
    ])("delivers the complete %s callback to an unindexed launcher through GIO", async ([, target], context) => {
        try {
            execFileSync("gio", ["version"]);
        } catch {
            context.skip("GIO is unavailable");
        }
        const appImagePath = path.join(home, "Aether test.AppImage");
        await writeFile(appImagePath, '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/received"\n', { mode: 0o755 });
        await registerAppImageDesktopEntry({
            appPath: appImagePath,
            iconSource: appImagePath,
            dataHome: path.join(home, "share"),
            desktopName: "aether.desktop",
            protocols: [scheme, "aether"],
        });
        await registerLinuxSignInHandler(scheme, "aether.desktop");
        const callback = `${scheme}:${target}`;
        execFileSync("gio", ["open", callback]);
        await expect.poll(() => readFile(path.join(home, "received"), "utf8")).toBe(`${callback}\n`);
    });

    it("uses xdg-mime for just the sign-in scheme when GIO is missing", async () => {
        vi.stubEnv("PATH", home);
        const output = path.join(home, "args");
        await writeFile(path.join(home, "xdg-mime"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/args"\n', {
            mode: 0o755,
        });
        await registerLinuxSignInHandler(scheme, "aether.desktop");
        expect(await readFile(output, "utf8")).toBe(`default\naether.desktop\nx-scheme-handler/${scheme}\n`);
    });
});
