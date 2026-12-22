import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, constants, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { MATRIX_SCHEME } from "./matrix-uri.js";

const run = promisify(execFile);

/**
 * Register the sign-in scheme directly, even if the desktop has not indexed the launcher yet.
 * xdg-settings can mistake the quotes around an AppImage path for part of the executable name.
 */
export async function registerLinuxSignInHandler(protocol: string, desktopName: string): Promise<void> {
    const mime = `x-scheme-handler/${protocol}`;
    const options = { timeout: 5000 };
    try {
        await run("gio", ["mime", mime, desktopName], options);
    } catch {
        // Minimal desktops may only have xdg-utils installed.
        await run("xdg-mime", ["default", desktopName, mime], options);
    }
}

/** Key marking desktop entries that Aether wrote for itself and may rewrite. */
const MANAGED_KEY = "X-Aether-AppImage";

/** Where and how to register the running app with the desktop. */
export interface AppImageDesktopEntryOptions {
    /** Absolute path of the running AppImage file (the `APPIMAGE` environment variable), or of an installed app. */
    appPath: string;
    /** The program to run instead of the app, which starts it. */
    launcherPath?: string;
    /** Icon inside the app. */
    iconSource: string;
    /** The user's data directory, `$XDG_DATA_HOME` or `~/.local/share`. */
    dataHome: string;
    /** Desktop entry file name, such as `aether.desktop`. It also names the window's app id. */
    desktopName: string;
    /** The app's own URL schemes, such as the sign-in callback scheme and `aether`. Matrix links are handled as well. */
    protocols: string[];
}

/** Returns the user's data directory following the XDG base directory rules. */
export function getXdgDataHome(env: NodeJS.ProcessEnv, home: string): string {
    const dataHome = env.XDG_DATA_HOME;
    return dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home, ".local/share");
}

// Desktop-entry values and quoted Exec arguments have separate escape rules.
function desktopValue(value: string): string {
    return value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\r", "\\r");
}

function desktopQuote(value: string): string {
    return `"${desktopValue(value.replace(/[\\`"$]/g, "\\$&")).replaceAll("%", "%%")}"`;
}

async function readIfExists(file: string): Promise<Buffer | undefined> {
    try {
        return await readFile(file);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
    }
}

function isManagedEntry(entry: string): boolean {
    return entry.split("\n").some((line) => line.startsWith(`${MANAGED_KEY}=`));
}

function getIconPath(dataHome: string, appId: string): string {
    return path.join(dataHome, "icons/hicolor/512x512/apps", `${appId}.png`);
}

/** A launcher from the install script or the user, whose program still exists, is left alone. */
async function isWorkingForeignEntry(entry: string): Promise<boolean> {
    if (isManagedEntry(entry)) return false;
    const tryExec = /^TryExec=(.+)$/m.exec(entry)?.[1];
    if (!tryExec || !path.isAbsolute(tryExec)) return false;
    try {
        await access(tryExec, constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

async function writeIfChanged(file: string, content: Buffer): Promise<void> {
    const existing = await readIfExists(file);
    if (existing?.equals(content)) return;
    await mkdir(path.dirname(file), { recursive: true });
    // Write beside the target and rename, so the desktop never reads a half-written file.
    const staging = `${file}.${process.pid}.tmp`;
    await writeFile(staging, content);
    await rename(staging, file);
}

/**
 * Registers a running AppImage with the desktop: a launcher in the application menu, the taskbar icon and the
 * handler for sign-in and Matrix links. An AppImage registers nothing when downloaded, and updates can rename the file, so
 * this runs on every launch and rewrites the entry whenever the AppImage path changes.
 *
 * An installed package such as the .deb has an entry of its own for all of this. It gets one here only to start the
 * launcher, which the desktop uses instead. The desktop ignores it once the package is removed, because of its TryExec.
 * @returns whether the entry now points at this AppImage. False when a working launcher from elsewhere was kept.
 */
export async function registerAppImageDesktopEntry(options: AppImageDesktopEntryOptions): Promise<boolean> {
    const entryPath = path.join(options.dataHome, "applications", options.desktopName);
    const existing = await readIfExists(entryPath);
    if (existing && (await isWorkingForeignEntry(existing.toString("utf8")))) return false;

    const appId = options.desktopName.replace(/\.desktop$/, "");
    // The mounted AppImage disappears when the app quits, so the icon must be copied out of it.
    const iconPath = getIconPath(options.dataHome, appId);
    await writeIfChanged(iconPath, await readFile(options.iconSource));

    const entry = [
        "[Desktop Entry]",
        "Type=Application",
        "Name=Aether",
        "Comment=Matrix messaging and calls",
        `Exec=${desktopQuote(options.launcherPath ?? options.appPath)} %U`,
        `TryExec=${desktopValue(options.appPath)}`,
        `Icon=${desktopValue(iconPath)}`,
        "Terminal=false",
        "Categories=Network;InstantMessaging;Chat;",
        `MimeType=${[...options.protocols, MATRIX_SCHEME].map((scheme) => `x-scheme-handler/${scheme};`).join("")}`,
        "StartupNotify=true",
        // Matches the window's app id, which is how the taskbar finds this entry's icon.
        `StartupWMClass=${appId}`,
        `${MANAGED_KEY}=true`,
        "",
    ].join("\n");
    await writeIfChanged(entryPath, Buffer.from(entry));
    return true;
}

/** The command that the install script used to write. See scripts/install-aether-appimage.ts. */
const INSTALLED_COMMAND =
    '#!/bin/sh\nunset ELECTRON_RUN_AS_NODE\nexec "$HOME/.local/opt/aether/Aether.AppImage" "$@"\n';

/**
 * Makes the command of the install script use the launcher, if it is still as the script wrote it.
 * @param home The user's home directory.
 * @param launcherPath The launcher, which starts the AppImage that the command starts.
 */
export async function updateInstalledCommand(home: string, launcherPath: string): Promise<void> {
    const command = path.join(home, ".local/bin/aether");
    const existing = await readIfExists(command);
    if (existing?.toString("utf8") !== INSTALLED_COMMAND) return;
    const launcher = launcherPath.replace(/[\\`"$]/g, "\\$&");
    const staging = `${command}.${process.pid}.tmp`;
    await writeFile(
        staging,
        INSTALLED_COMMAND.replace("exec ", () => `[ -x "${launcher}" ] && exec "${launcher}" "$@"\nexec `),
        { mode: 0o755 },
    );
    await rename(staging, command);
}

/**
 * Removes the launcher and icon an AppImage wrote for itself. An installed package such as the .deb has its own
 * system launcher, and the user's copy would take its place and open the AppImage instead.
 * @param dataHome The user's data directory, `$XDG_DATA_HOME` or `~/.local/share`.
 * @param desktopName Desktop entry file name, such as `aether.desktop`.
 * @returns whether an AppImage launcher was removed.
 */
export async function removeAppImageDesktopEntry(dataHome: string, desktopName: string): Promise<boolean> {
    const entryPath = path.join(dataHome, "applications", desktopName);
    const existing = await readIfExists(entryPath);
    if (!existing || !isManagedEntry(existing.toString("utf8"))) return false;

    await rm(entryPath, { force: true });
    await rm(getIconPath(dataHome, desktopName.replace(/\.desktop$/, "")), { force: true });
    return true;
}
