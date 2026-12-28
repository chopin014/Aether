/*
Copyright 2022-2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { app, desktopCapturer, ipcMain, net, powerMonitor, powerSaveBlocker, TouchBar, nativeImage } from "electron";

import IpcMainEvent = Electron.IpcMainEvent;
import { selectDesktopAudio } from "./desktop-audio.js";
import { randomArray } from "./utils.js";
import { consumeDisplayMediaCallback, setSelectedDisplayMediaSource } from "./displayMediaCallback.js";
import Store, { clearData } from "./store.js";
import { getConfig } from "./config.js";
import { setDesktopShellTitleBarColors } from "./desktop-shell-titlebar.js";
import { fetchDiscordTemplate } from "./discord-template.js";
import { downloadFolder } from "./download-folder.js";
import { fetchForLinkPreview } from "./link-preview-fetch.js";
import { linkPreviewRequest } from "./link-preview-proxy.js";
import type { DesktopUpdater } from "./updater.js";

/**
 * The updater, loaded the first time it is needed: it takes a while to load, and the app's first screen does not
 * wait for it.
 */
async function loadUpdater(): Promise<DesktopUpdater> {
    return (await import("./updater.js")).desktopUpdater;
}

let capturerSources: Electron.DesktopCapturerSource[] = [];
let focusHandlerAttached = false;
ipcMain.on("loudNotification", function (): void {
    if (process.platform === "win32" || process.platform === "linux") {
        if (global.mainWindow && !global.mainWindow.isFocused() && !focusHandlerAttached) {
            global.mainWindow.flashFrame(true);
            global.mainWindow.once("focus", () => {
                global.mainWindow?.flashFrame(false);
                focusHandlerAttached = false;
            });
            focusHandlerAttached = true;
        }
    }
});

let powerSaveBlockerId: number | null = null;
ipcMain.on("app_onAction", function (_ev: IpcMainEvent, payload) {
    switch (payload.action) {
        case "call_state": {
            if (powerSaveBlockerId !== null && powerSaveBlocker.isStarted(powerSaveBlockerId)) {
                if (payload.state === "ended") {
                    powerSaveBlocker.stop(powerSaveBlockerId);
                    powerSaveBlockerId = null;
                }
            } else {
                if (powerSaveBlockerId === null && payload.state === "connected") {
                    powerSaveBlockerId = powerSaveBlocker.start("prevent-display-sleep");
                }
            }
            break;
        }
    }
});

ipcMain.on("ipcCall", function (ev: IpcMainEvent, payload): Promise<void> {
    // The page waits for every call's answer with no time limit, so a handler that throws still answers.
    return handleIpcCall(ev, payload).catch((e) => {
        console.error(`IPC call ${payload?.name} failed`, e);
        global.mainWindow?.webContents.send("ipcReply", {
            id: payload?.id,
            error: { name: e instanceof Error ? e.name : "Error", message: e instanceof Error ? e.message : String(e) },
        });
    });
});

async function handleIpcCall(_ev: IpcMainEvent, payload: any): Promise<void> {
    const store = Store.instance;
    if (!global.mainWindow || !store) return;

    const args = payload.args || [];
    let ret: any;
    let error: string | { message: string; name?: string } | undefined;

    switch (payload.name) {
        case "setWindowControlsTheme":
            if (_ev.sender === global.mainWindow.webContents && _ev.senderFrame === _ev.sender.mainFrame) {
                setDesktopShellTitleBarColors(global.mainWindow, getConfig(), process.platform, args[0], args[1]);
            }
            break;
        case "getUpdateFeedUrl":
            if (_ev.sender === global.mainWindow.webContents && _ev.senderFrame === _ev.sender.mainFrame) {
                ret = (await loadUpdater()).getFeedUrl();
            } else {
                return;
            }
            break;
        case "getDesktopUpdateState":
            if (_ev.sender !== global.mainWindow.webContents || _ev.senderFrame !== _ev.sender.mainFrame) return;
            ret = (await loadUpdater()).getState();
            break;
        case "pickDownloadFolder":
            if (_ev.sender !== global.mainWindow.webContents || _ev.senderFrame !== _ev.sender.mainFrame) return;
            ret = await downloadFolder.pick(global.mainWindow);
            break;
        case "expectDownload":
            if (_ev.sender !== global.mainWindow.webContents || _ev.senderFrame !== _ev.sender.mainFrame) return;
            downloadFolder.expect(args[0], args[1]);
            break;
        case "getSystemLanguages":
            ret = app.getPreferredSystemLanguages();
            break;
        case "setLanguage":
            global.appLocalization.setAppLocale(args[0]);
            break;
        case "getAppVersion":
            ret = app.getVersion();
            break;
        case "getSystemDoNotDisturb":
            // null when the system's Do Not Disturb state cannot be read here.
            ret = (await (await import("./system-do-not-disturb.js")).systemDoNotDisturb.isActive()) ?? null;
            break;
        case "getSystemIdleTime":
            // Seconds since the last keyboard or mouse input anywhere on the computer, not only in this window.
            ret = powerMonitor.getSystemIdleTime();
            break;
        case "focusWindow":
            if (global.mainWindow.isMinimized()) {
                global.mainWindow.restore();
            } else {
                global.mainWindow.show();
                global.mainWindow.focus();
            }
            break;

        case "navigateBack":
            if (global.mainWindow.webContents.canGoBack()) {
                global.mainWindow.webContents.goBack();
            }
            break;
        case "navigateForward":
            if (global.mainWindow.webContents.canGoForward()) {
                global.mainWindow.webContents.goForward();
            }
            break;
        case "setSpellCheckEnabled":
            if (typeof args[0] !== "boolean") return;

            global.mainWindow.webContents.session.setSpellCheckerEnabled(args[0]);
            store.set("spellCheckerEnabled", args[0]);
            break;

        case "getSpellCheckEnabled":
            ret = store.get("spellCheckerEnabled");
            break;

        case "setSpellCheckLanguages":
            try {
                global.mainWindow.webContents.session.setSpellCheckerLanguages(args[0]);
            } catch (er) {
                console.log("There were problems setting the spellcheck languages", er);
            }
            break;

        case "getSpellCheckLanguages":
            ret = global.mainWindow.webContents.session.getSpellCheckerLanguages();
            break;
        case "getAvailableSpellCheckLanguages":
            ret = global.mainWindow.webContents.session.availableSpellCheckerLanguages;
            break;

        case "getPickleKey":
            try {
                ret = (await store.getSecret(`${args[0]}|${args[1]}`)) ?? null;
            } catch (e) {
                // An error is thrown if we can't initialise safeStorage, or if a stored secret exists
                // but can't be decrypted this launch (SafeStorageDecryptionError, e.g. the OS keychain
                // is temporarily unavailable). Report this to the renderer as an error rather than as
                // an absent pickle key: the two need very different handling. An absent key means a
                // new one can safely be created, whereas here we must NOT destroy the existing secret
                // (see createPickleKey below) and the read may well succeed if retried once the
                // keychain is readable again. See element-web#32521 / #32715.
                console.error("Failed to get pickle key", e);
                error = {
                    name: e instanceof Error ? e.name : "Error",
                    message: e instanceof Error ? e.message : String(e),
                };
            }
            break;

        case "createPickleKey":
            try {
                // Never overwrite a pickle key that already exists but is currently undecryptable.
                // Overwriting it with a freshly-generated key would turn a transient keychain failure
                // into permanent session and encryption-key loss. Preserve it so the existing session
                // can be restored on a later launch once the keychain is readable again.
                if (await store.isSecretUndecryptable(`${args[0]}|${args[1]}`)) {
                    console.warn("Refusing to overwrite an existing undecryptable pickle key; preserving it");
                    ret = null;
                } else {
                    const pickleKey = await randomArray(32);
                    await store.setSecret(`${args[0]}|${args[1]}`, pickleKey);
                    ret = pickleKey;
                }
            } catch (e) {
                console.error("Failed to create pickle key", e);
                ret = null;
            }
            break;

        case "destroyPickleKey":
            try {
                await store.deleteSecret(`${args[0]}|${args[1]}`);
            } catch (e) {
                console.error("Failed to destroy pickle key", e);
            }
            break;
        case "getDesktopCapturerSources":
            try {
                capturerSources = await desktopCapturer.getSources(args[0]);
                ret = capturerSources.map((source) => ({
                    id: source.id,
                    name: source.name,
                    thumbnailURL: source.thumbnail.toDataURL(),
                }));
            } catch (e) {
                console.error("Failed to get desktop capturer sources", e);
                capturerSources = [];
                ret = [];
            }
            break;
        case "callDisplayMediaCallback": {
            if (_ev.sender !== global.mainWindow.webContents || _ev.senderFrame !== _ev.sender.mainFrame) return;
            const callback = consumeDisplayMediaCallback();
            if (callback) {
                if (args[0]) {
                    const source = capturerSources.find((entry) => entry.id === args[0].id);
                    setSelectedDisplayMediaSource(source && { id: source.id, display_id: source.display_id });
                }
                capturerSources = [];
                selectDesktopAudio(args[0]?.id ?? "", args[1] === true);
                callback(args[0] ? { video: args[0] } : null);
            }
            ret = null;
            break;
        }

        case "fetchDiscordTemplate":
            // Only the app itself, not a page it shows, may ask: the request goes out from this machine.
            if (_ev.sender !== global.mainWindow.webContents || _ev.senderFrame !== _ev.sender.mainFrame) return;
            try {
                ret = await fetchDiscordTemplate(args[0], (url, init) => net.fetch(url, init));
            } catch (e) {
                error = { name: "DiscordTemplateError", message: e instanceof Error ? e.message : String(e) };
            }
            break;

        case "fetchForLinkPreview":
            // Only the app itself, as above.
            if (_ev.sender !== global.mainWindow.webContents || _ev.senderFrame !== _ev.sender.mainFrame) return;
            try {
                const request = linkPreviewRequest(global.mainWindow.webContents.session);
                ret = await fetchForLinkPreview(args[0], args[1], app.getLocale(), request);
            } catch (e) {
                error = { name: "LinkPreviewError", message: e instanceof Error ? e.message : String(e) };
            }
            break;

        case "clearStorage":
            await clearData(global.mainWindow.webContents.session);
            ret = null;
            break;

        case "breadcrumbs": {
            if (process.platform === "darwin") {
                const { TouchBarPopover, TouchBarButton } = TouchBar;

                const recentsBar = new TouchBar({
                    items: args[0].map((r: { roomId: string; avatarUrl: string | null; initial: string }) => {
                        const defaultColors = ["#0DBD8B", "#368bd6", "#ac3ba8"];
                        let total = 0;
                        for (let i = 0; i < r.roomId.length; ++i) {
                            total += r.roomId.charCodeAt(i);
                        }

                        const button = new TouchBarButton({
                            label: r.initial,
                            backgroundColor: defaultColors[total % defaultColors.length],
                            click: (): void => {
                                void global.mainWindow?.loadURL(`vector://vector/webapp/#/room/${r.roomId}`);
                            },
                        });
                        if (r.avatarUrl) {
                            void global.mainWindow?.webContents.session
                                .fetch(r.avatarUrl)
                                .then((resp) => {
                                    if (!resp.ok) return;
                                    return resp.arrayBuffer();
                                })
                                .then((arrayBuffer) => {
                                    if (!arrayBuffer) return;
                                    const buffer = Buffer.from(arrayBuffer);
                                    button.icon = nativeImage.createFromBuffer(buffer);
                                    button.label = "";
                                    button.backgroundColor = "";
                                });
                        }
                        return button;
                    }),
                });

                const touchBar = new TouchBar({
                    items: [
                        new TouchBarPopover({
                            label: "Recents",
                            showCloseButton: true,
                            items: recentsBar,
                        }),
                    ],
                });
                global.mainWindow.setTouchBar(touchBar);
            }
            break;
        }

        default:
            global.mainWindow.webContents.send("ipcReply", {
                id: payload.id,
                error: "Unknown IPC Call: " + payload.name,
            });
            return;
    }

    global.mainWindow?.webContents.send("ipcReply", {
        id: payload.id,
        reply: ret,
        error,
    });
}

ipcMain.handle("getConfig", getConfig);

const initialisePromiseWithResolvers = Promise.withResolvers<void>();
export const initialisePromise = initialisePromiseWithResolvers.promise;

ipcMain.once("initialise", () => {
    initialisePromiseWithResolvers.resolve();
});
