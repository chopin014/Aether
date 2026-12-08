/*
Copyright 2024-2025 New Vector Ltd.
Copyright 2017 Karl Glatz <karl@glatz.biz>
Copyright 2017 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { app, Tray, Menu, nativeImage, type NativeImage } from "electron";
import { createHash } from "node:crypto";
import { v5 as uuidv5 } from "uuid";
import { writeFile } from "node:fs/promises";
import pngToIco from "png-to-ico";
import path from "node:path";

import { _t } from "./language-helper.js";
import { getBuildConfig } from "./build-config.js";
import { getIconPath } from "./icon.js";
import { getConfig } from "./config.js";

// This hardcoded uuid is an arbitrary v4 uuid generated on https://www.uuidgenerator.net/version4
const UUID_NAMESPACE = "9fc9c6a0-9ffe-45c9-9cd7-5639ae38b232";

let trayIcon: Tray | null = null;
/** While someone controls this computer through remote play, how the tray's stop item ends it. */
let remoteControlStop: (() => void) | null = null;

export function hasTray(): boolean {
    return trayIcon !== null;
}

export function destroy(): void {
    if (trayIcon) {
        trayIcon.destroy();
        trayIcon = null;
    }
}

function toggleWin(): void {
    if (global.mainWindow?.isVisible() && !global.mainWindow.isMinimized() && global.mainWindow.isFocused()) {
        global.mainWindow.hide();
    } else {
        if (global.mainWindow?.isMinimized()) global.mainWindow.restore();
        if (!global.mainWindow?.isVisible()) global.mainWindow?.show();
        global.mainWindow?.focus();
    }
}

/** The most converted Windows icons kept, one per unread badge seen. */
const WINDOWS_ICON_CACHE_SIZE = 32;
/** Windows icons converted from favicons, by favicon. */
const windowsIcons = new Map<string, Promise<NativeImage>>();

/**
 * The Windows icon for a favicon. The unread badge moves between a few favicons, so each is converted and written
 * once, to a file of its own: rewriting one shared file on every change raced with itself and kept antivirus scanning
 * it, while the main thread read it back.
 */
function getWindowsIcon(favicon: string, image: NativeImage): Promise<NativeImage> {
    let icon = windowsIcons.get(favicon);
    if (!icon) {
        icon = (async (): Promise<NativeImage> => {
            const name = createHash("sha256").update(favicon).digest("hex").slice(0, 16);
            const icoPath = path.join(app.getPath("temp"), `aether_tray_${name}.ico`);
            await writeFile(icoPath, await pngToIco(image.toPNG()));
            return nativeImage.createFromPath(icoPath);
        })();
        icon.catch(() => windowsIcons.delete(favicon));
        windowsIcons.set(favicon, icon);
        if (windowsIcons.size > WINDOWS_ICON_CACHE_SIZE) windowsIcons.delete(windowsIcons.keys().next().value!);
    }
    return icon;
}

export async function create(): Promise<void> {
    // no trays on darwin
    if (process.platform === "darwin" || trayIcon) return;
    const iconPath = await getIconPath();
    const defaultIcon = nativeImage.createFromPath(iconPath);

    const buildConfig = getBuildConfig();
    if (process.platform === "win32" && app.isPackaged && buildConfig.windowsCertSubjectName) {
        // Providing a GUID lets Windows be smarter about maintaining user's tray preferences
        // https://github.com/electron/electron/pull/21891
        // We generate the GUID in a custom arbitrary namespace and use the subject name & userData path
        // to differentiate different app builds on the same system.
        const guid = uuidv5(`${buildConfig.windowsCertSubjectName}:${app.getPath("userData")}`, UUID_NAMESPACE);
        trayIcon = new Tray(defaultIcon, guid);
    } else {
        trayIcon = new Tray(defaultIcon);
    }

    trayIcon.setToolTip(getConfig().brand);
    initApplicationMenu();
    trayIcon.on("click", toggleWin);

    // See also, badge.ts
    let lastFavicon: string | null = null;
    // Counts favicon changes, so a slow Windows icon conversion never replaces a newer icon.
    let faviconGeneration = 0;
    global.mainWindow?.webContents.on("page-favicon-updated", async function (ev, favicons) {
        const generation = ++faviconGeneration;
        if (!favicons || favicons.length <= 0 || !favicons[0].startsWith("data:")) {
            if (lastFavicon !== null) {
                global.mainWindow?.setIcon(defaultIcon);
                trayIcon?.setImage(defaultIcon);
                lastFavicon = null;
            }
            return;
        }

        // No need to change, shortcut
        if (favicons[0] === lastFavicon) return;
        lastFavicon = favicons[0];

        let newFavicon = nativeImage.createFromDataURL(favicons[0]);

        // Windows likes ico's too much.
        if (process.platform === "win32") {
            try {
                newFavicon = await getWindowsIcon(favicons[0], newFavicon);
            } catch (e) {
                console.error("Failed to make win32 ico", e);
            }
            if (generation !== faviconGeneration) return;
            // Always update the tray icon for Windows.
            trayIcon?.setImage(newFavicon);
        } else {
            trayIcon?.setImage(newFavicon);
            global.mainWindow?.setIcon(newFavicon);
        }
    });

    global.mainWindow?.webContents.on("page-title-updated", function (ev, title) {
        trayIcon?.setToolTip(title);
    });
}

/** Shows a "Stop remote control" item at the top of the tray menu while given a handler, and hides it with null. */
export function setRemoteControlStop(onStop: (() => void) | null): void {
    remoteControlStop = onStop;
    initApplicationMenu();
}

export function initApplicationMenu(): void {
    if (!trayIcon) {
        return;
    }

    const stop = remoteControlStop;
    const contextMenu = Menu.buildFromTemplate([
        ...(stop
            ? [{ label: _t("remote_play|stop_control"), click: (): void => stop() }, { type: "separator" as const }]
            : []),
        {
            label: _t("action|show_hide"),
            click: toggleWin,
        },
        { type: "separator" },
        {
            label: _t("action|quit"),
            click: function (): void {
                app.quit();
            },
        },
    ]);

    trayIcon.setContextMenu(contextMenu);
}
