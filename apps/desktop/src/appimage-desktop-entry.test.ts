import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { installAetherAppImage } from "../scripts/install-aether-appimage.ts";
import {
    getXdgDataHome,
    registerAppImageDesktopEntry,
    removeAppImageDesktopEntry,
    updateInstalledCommand,
} from "./appimage-desktop-entry.js";

describe("registerAppImageDesktopEntry", () => {
    let root: string;
    let dataHome: string;
    let iconSource: string;
    const entryPath = (): string => path.join(dataHome, "applications/aether.desktop");
    const iconPath = (): string => path.join(dataHome, "icons/hicolor/512x512/apps/aether.png");

    const register = (appImagePath: string): Promise<boolean> =>
        registerAppImageDesktopEntry({
            appImagePath,
            iconSource,
            dataHome,
            desktopName: "aether.desktop",
            protocols: ["im.aetherspace.desktop", "aether"],
        });

    beforeEach(async () => {
        root = await mkdtemp(path.join(tmpdir(), "aether-appimage-entry-"));
        dataHome = path.join(root, "share");
        iconSource = path.join(root, "mount/resources/build/icon.png");
        await mkdir(path.dirname(iconSource), { recursive: true });
        await writeFile(iconSource, "png bytes");
    });

    afterEach(async () => {
        await rm(root, { recursive: true, force: true });
    });

    it("creates a launcher that handles sign-in links and shows the app icon", async () => {
        await expect(register("/home/user/Downloads/Aether-0.1.13-linux-x86_64.AppImage")).resolves.toBe(true);

        const entry = await readFile(entryPath(), "utf8");
        expect(entry).toContain('Exec="/home/user/Downloads/Aether-0.1.13-linux-x86_64.AppImage" %U\n');
        expect(entry).toContain("TryExec=/home/user/Downloads/Aether-0.1.13-linux-x86_64.AppImage\n");
        expect(entry).toContain(
            "MimeType=x-scheme-handler/im.aetherspace.desktop;x-scheme-handler/aether;x-scheme-handler/matrix;\n",
        );
        expect(entry).toContain(`Icon=${iconPath()}\n`);
        expect(entry).toContain("StartupWMClass=aether\n");
        await expect(readFile(iconPath(), "utf8")).resolves.toBe("png bytes");
    });

    it("points the launcher at the new file after an update renames the AppImage", async () => {
        await register("/home/user/Apps/Aether-0.1.13-linux-x86_64.AppImage");
        await register("/home/user/Apps/Aether-0.1.14-linux-x86_64.AppImage");

        const entry = await readFile(entryPath(), "utf8");
        expect(entry).toContain('Exec="/home/user/Apps/Aether-0.1.14-linux-x86_64.AppImage" %U\n');
        expect(entry).not.toContain("0.1.13");
    });

    it("runs the program that opens the app at once, and still goes away with the AppImage", async () => {
        await registerAppImageDesktopEntry({
            appImagePath: "/opt/Aether.AppImage",
            launcherPath: "/home/user/.config/Aether/launcher/aether-launcher",
            iconSource,
            dataHome,
            desktopName: "aether.desktop",
            protocols: [],
        });
        const entry = await readFile(entryPath(), "utf8");
        expect(entry).toContain('Exec="/home/user/.config/Aether/launcher/aether-launcher" %U\n');
        expect(entry).toContain("TryExec=/opt/Aether.AppImage\n");
    });

    it("does not rewrite an unchanged launcher", async () => {
        await register("/opt/Aether.AppImage");
        const before = await stat(entryPath());
        await new Promise((resolve) => setTimeout(resolve, 20));

        await register("/opt/Aether.AppImage");

        expect((await stat(entryPath())).mtimeMs).toBe(before.mtimeMs);
    });

    it("replaces a hand-made launcher without a program check", async () => {
        await mkdir(path.dirname(entryPath()), { recursive: true });
        await writeFile(entryPath(), '[Desktop Entry]\nName=Aether\nExec="/old/Aether.AppImage" %U\n');

        await expect(register("/new/Aether.AppImage")).resolves.toBe(true);

        expect(await readFile(entryPath(), "utf8")).toContain('Exec="/new/Aether.AppImage" %U\n');
    });

    it("keeps a working launcher from the install script", async () => {
        const launcher = path.join(root, "bin/aether");
        await mkdir(path.dirname(launcher), { recursive: true });
        await writeFile(launcher, "#!/bin/sh\n");
        await chmod(launcher, 0o755);
        const installed = `[Desktop Entry]\nExec="${launcher}" %U\nTryExec=${launcher}\n`;
        await mkdir(path.dirname(entryPath()), { recursive: true });
        await writeFile(entryPath(), installed);

        await expect(register("/home/user/Downloads/Aether.AppImage")).resolves.toBe(false);

        await expect(readFile(entryPath(), "utf8")).resolves.toBe(installed);
    });

    it("replaces a script launcher whose program was removed", async () => {
        await mkdir(path.dirname(entryPath()), { recursive: true });
        await writeFile(entryPath(), `[Desktop Entry]\nTryExec=${path.join(root, "missing/aether")}\n`);

        await expect(register("/home/user/Aether.AppImage")).resolves.toBe(true);
    });

    it("escapes paths with spaces, quotes and percent signs", async () => {
        await register('/home/user/My "Apps"/100% Aether.AppImage');

        expect(await readFile(entryPath(), "utf8")).toContain(
            'Exec="/home/user/My \\\\"Apps\\\\"/100%% Aether.AppImage" %U\n',
        );
    });
});

describe("removeAppImageDesktopEntry", () => {
    let dataHome: string;
    const entryPath = (): string => path.join(dataHome, "applications/aether.desktop");
    const iconPath = (): string => path.join(dataHome, "icons/hicolor/512x512/apps/aether.png");

    beforeEach(async () => {
        dataHome = await mkdtemp(path.join(tmpdir(), "aether-appimage-remove-"));
    });

    afterEach(async () => {
        await rm(dataHome, { recursive: true, force: true });
    });

    it("removes the launcher and icon an AppImage wrote", async () => {
        const iconSource = path.join(dataHome, "source.png");
        await writeFile(iconSource, "png bytes");
        await registerAppImageDesktopEntry({
            appImagePath: "/home/user/Aether.AppImage",
            iconSource,
            dataHome,
            desktopName: "aether.desktop",
            protocols: ["im.aetherspace.desktop", "aether"],
        });

        await expect(removeAppImageDesktopEntry(dataHome, "aether.desktop")).resolves.toBe(true);

        await expect(stat(entryPath())).rejects.toThrow();
        await expect(stat(iconPath())).rejects.toThrow();
    });

    it("leaves launchers it did not write", async () => {
        await mkdir(path.dirname(entryPath()), { recursive: true });
        await writeFile(entryPath(), '[Desktop Entry]\nExec="/home/user/.local/bin/aether" %U\n');

        await expect(removeAppImageDesktopEntry(dataHome, "aether.desktop")).resolves.toBe(false);
        await expect(removeAppImageDesktopEntry(path.join(dataHome, "empty"), "aether.desktop")).resolves.toBe(false);

        await expect(stat(entryPath())).resolves.toBeDefined();
    });
});

describe("getXdgDataHome", () => {
    it("uses XDG_DATA_HOME when it is an absolute path", () => {
        expect(getXdgDataHome({ XDG_DATA_HOME: "/data" }, "/home/user")).toBe("/data");
    });

    it("falls back to ~/.local/share", () => {
        expect(getXdgDataHome({}, "/home/user")).toBe("/home/user/.local/share");
        expect(getXdgDataHome({ XDG_DATA_HOME: "relative" }, "/home/user")).toBe("/home/user/.local/share");
    });
});

describe("updateInstalledCommand", () => {
    let home: string;
    const command = (): string => path.join(home, ".local/bin/aether");

    beforeEach(async () => {
        home = await mkdtemp(path.join(tmpdir(), "aether-installed-command-"));
        const image = path.join(home, "download.AppImage");
        await writeFile(image, "image");
        await installAetherAppImage(image, home);
    });

    afterEach(async () => {
        await rm(home, { recursive: true, force: true });
    });

    it("makes the install script's command use the launcher when it is there", async () => {
        await updateInstalledCommand(home, "/home/user/$config/launcher");
        const updated = await readFile(command(), "utf8");
        expect(updated).toBe(
            [
                "#!/bin/sh",
                "unset ELECTRON_RUN_AS_NODE",
                '[ -x "/home/user/\\$config/launcher" ] && exec "/home/user/\\$config/launcher" "$@"',
                'exec "$HOME/.local/opt/aether/Aether.AppImage" "$@"',
                "",
            ].join("\n"),
        );
        expect((await stat(command())).mode & 0o777).toBe(0o755);

        await updateInstalledCommand(home, "/other");
        await expect(readFile(command(), "utf8")).resolves.toBe(updated);
    });

    it("leaves a command that someone changed alone", async () => {
        await writeFile(command(), "#!/bin/sh\nexec something-else\n");
        await updateInstalledCommand(home, "/launcher");
        await expect(readFile(command(), "utf8")).resolves.toBe("#!/bin/sh\nexec something-else\n");
        await rm(command());
        await expect(updateInstalledCommand(home, "/launcher")).resolves.toBeUndefined();
    });
});
