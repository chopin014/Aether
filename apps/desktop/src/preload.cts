/*
Copyright 2024 New Vector Ltd.
Copyright 2018, 2019 , 2021 New Vector Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// This file is compiled to CommonJS rather than ESM otherwise the browser chokes on the import statement.

import { ipcRenderer, contextBridge, webUtils, type IpcRendererEvent } from "electron";
import type { ConfigOptions } from "./config.js" with { "resolution-mode": "import" };
import type {
    DesktopActivitiesApi,
    DesktopActivitiesState,
    DesktopAudioApi,
    DirectShareApi,
    DesktopAudioPacket,
    HomeserverFetchRequest,
    HomeserverFetchResponse,
    RemotePlayClipboardApi,
    RemotePlayClipboardValue,
    RemotePlayPadApi,
    RemotePlayPadEvent,
    RemotePlayPadType,
    SiteViewApi,
    SiteViewEvent,
    X509Api,
} from "shared-types" with { "resolution-mode": "import" };

import type { ShortcutConfiguration, ShortcutEvent, ShortcutResult } from "./global-shortcuts/types.js" with {
    "resolution-mode": "import",
};

// Expose only expected IPC wrapper APIs to the renderer process to avoid
// handing out generalised messaging access.

const CHANNELS = [
    "app_onAction",
    "aether:update-state",
    "before-quit",
    "quit-ready",
    "check_updates",
    "install_update",
    "ipcCall",
    "ipcReply",
    "loudNotification",
    "preferences",
    "seshat",
    "seshatReply",
    "setBadgeCount",
    "update-downloaded",
    "userDownloadCompleted",
    "userDownloadAction",
    "openDesktopCapturerSourcePicker",
    "openMatrixLink",
    "userAccessToken",
    "homeserverUrl",
    "serverSupportedVersions",
    "showToast",
];

/** What covers the page until the app has drawn its first screen, or `null` once it is not wanted any more. */
let lastScreen: HTMLElement | null | undefined;

/** Where the picture was last clicked, in pixels of the screen. */
let pictureClick: [x: number, y: number] | undefined;

function removeLastScreen(): void {
    lastScreen?.remove();
    lastScreen = null;
    if (pictureClick) ipcRenderer.send("last-screen-clicked", ...pictureClick);
    pictureClick = undefined;
}

/**
 * Draw the last screen of the session before over the page, which has nothing to show while the app starts. It is one
 * picture, so it also keeps clicks from reaching the loading screen under it. The app gets the last of them once it is
 * there. See last-screen.ts and picture-click.ts.
 */
async function drawLastScreen(): Promise<void> {
    const picture: Uint8Array<ArrayBuffer> | undefined = await ipcRenderer.invoke("last-screen");
    if (!picture) return;
    const bitmap = decodeLastScreen(picture);
    if (!bitmap) return;
    // An image rather than a canvas, which waits for the graphics process: that is busy at this point of a start.
    const image = new Image();
    const url = URL.createObjectURL(bitmap);
    image.src = url;
    await image.decode().finally(() => URL.revokeObjectURL(url));
    if (!document.body) {
        await new Promise<void>((resolve) => {
            const observer = new MutationObserver(() => {
                if (!document.body) return;
                observer.disconnect();
                resolve();
            });
            observer.observe(document, { childList: true, subtree: true });
        });
    }
    if (lastScreen === null) return;

    lastScreen = document.createElement("div");
    lastScreen.setAttribute("aria-hidden", "true");
    lastScreen.style.cssText = "position:fixed;inset:0;overflow:hidden;z-index:2147483647;background:#05060c";
    // One pixel of the picture for each pixel of the screen, whatever the zoom.
    image.style.cssText = `position:absolute;left:0;top:0;width:${image.naturalWidth / window.devicePixelRatio}px`;
    lastScreen.addEventListener("click", ({ isTrusted, clientX, clientY }) => {
        const scale = window.devicePixelRatio;
        if (isTrusted) pictureClick = [Math.round(clientX * scale), Math.round(clientY * scale)];
    });
    lastScreen.append(image);
    document.body.append(lastScreen);
    requestAnimationFrame(() => setTimeout(() => ipcRenderer.send("last-screen-drawn"), 0));
}

/** Turn a picture in the form that encodePicture in last-screen.ts makes into a BMP, whose pixels are the same. */
function decodeLastScreen(picture: Uint8Array<ArrayBuffer>): Blob | undefined {
    const input = new Uint32Array(
        picture.byteOffset % 4 === 0 ? picture.buffer : picture.slice().buffer,
        picture.byteOffset % 4 === 0 ? picture.byteOffset : 0,
        picture.byteLength >> 2,
    );
    const [, width, height] = input;
    const output = new Uint32Array(width * height);
    for (let from = 6, to = 0; to < output.length;) {
        const count = input[from] & 0x7fffffff;
        if (!count || count > output.length - to) return undefined;
        if (input[from] >>> 31) {
            output.fill(input[from + 1], to, to + count);
            from += 2;
        } else {
            output.set(input.subarray(from + 1, from + 1 + count), to);
            from += 1 + count;
        }
        to += count;
    }
    const header = new DataView(new ArrayBuffer(54));
    header.setUint16(0, 0x424d); // "BM"
    header.setUint32(2, 54 + output.byteLength, true);
    header.setUint32(10, 54, true); // where the pixels start
    header.setUint32(14, 40, true); // the size of the rest of the header
    header.setInt32(18, width, true);
    header.setInt32(22, -height, true); // negative: the first row is the top one
    header.setUint16(26, 1, true);
    header.setUint16(28, 32, true); // bits of a pixel
    return new Blob([header, output], { type: "image/bmp" });
}

ipcRenderer.on("last-screen-over", removeLastScreen);
drawLastScreen().catch((e) => console.warn("Could not draw the last screen", e));

contextBridge.exposeInMainWorld("electron", {
    on(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): void {
        if (!CHANNELS.includes(channel)) {
            console.error(`Unknown IPC channel ${channel} ignored`);
            return;
        }
        ipcRenderer.on(channel, listener);
    },
    send(channel: string, ...args: any[]): void {
        if (!CHANNELS.includes(channel)) {
            console.error(`Unknown IPC channel ${channel} ignored`);
            return;
        }
        ipcRenderer.send(channel, ...args);
    },

    async initialise(): Promise<{
        protocol: string;
        sessionId: string;
        config: ConfigOptions;
        supportedSettings: Record<string, boolean>;
        /**
         * Do we need to render badge overlays for new notifications?
         */
        supportsBadgeOverlay: boolean;
    }> {
        ipcRenderer.emit("initialise");
        const [{ protocol, sessionId }, config, supportedSettings] = await Promise.all([
            ipcRenderer.invoke("getProtocol"),
            ipcRenderer.invoke("getConfig"),
            ipcRenderer.invoke("getSupportedSettings"),
        ]);
        return { protocol, sessionId, config, supportedSettings, supportsBadgeOverlay: process.platform === "win32" };
    },

    async setSettingValue(settingName: string, value: any): Promise<void> {
        return ipcRenderer.invoke("setSettingValue", settingName, value);
    },
    async getSettingValue(settingName: string): Promise<any> {
        return ipcRenderer.invoke("getSettingValue", settingName);
    },
    /** Tell the host the app drew its first screen, so it can show the window. */
    appContentShown(): void {
        removeLastScreen();
        ipcRenderer.send("app-content-shown");
    },

    desktopAudio:
        process.platform === "win32" || process.platform === "linux"
            ? ({
                  prepare: (audio: boolean) => ipcRenderer.invoke("aether:desktop-audio-prepare", audio),
                  start: (sessionId: string) => ipcRenderer.invoke("aether:desktop-audio-start", sessionId),
                  stop: (sessionId: string) => ipcRenderer.invoke("aether:desktop-audio-stop", sessionId),
                  onData: (listener: (packet: DesktopAudioPacket) => void) => {
                      const handler = (_event: IpcRendererEvent, packet: DesktopAudioPacket): void => listener(packet);
                      ipcRenderer.on("aether:desktop-audio-data", handler);
                      return () => ipcRenderer.removeListener("aether:desktop-audio-data", handler);
                  },
              } satisfies DesktopAudioApi)
            : undefined,

    // Virtual controllers for remote play, on Linux and Windows; the status explains anything else.
    remotePlay: {
        clipboard: {
            setAccess: (id, role) => ipcRenderer.send("aether:remote-play-clipboard-access", id, role),
            read: (id) => ipcRenderer.invoke("aether:remote-play-read-clipboard", id),
            write: (id, text) => ipcRenderer.invoke("aether:remote-play-write-clipboard", id, text),
            onChange: (listener) => {
                const handler = (_event: IpcRendererEvent, id: string, value: RemotePlayClipboardValue): void =>
                    listener(id, value);
                ipcRenderer.on("aether:remote-play-clipboard-changed", handler);
                return () => ipcRenderer.removeListener("aether:remote-play-clipboard-changed", handler);
            },
        } satisfies RemotePlayClipboardApi,
        status: () => ipcRenderer.invoke("aether:remote-play-status"),
        open: (seat: number, id: number, padType?: RemotePlayPadType) =>
            ipcRenderer.send("aether:remote-play-pad", "open", seat, id, padType),
        apply: (seat: number, state: Uint8Array) => ipcRenderer.send("aether:remote-play-pad", "apply", seat, state),
        close: (seat: number) => ipcRenderer.send("aether:remote-play-pad", "close", seat),
        renew: () => ipcRenderer.send("aether:remote-play-pad", "renew"),
        onEvent: (listener: (event: RemotePlayPadEvent) => void) => {
            const handler = (_event: IpcRendererEvent, event: RemotePlayPadEvent): void => listener(event);
            ipcRenderer.on("aether:remote-play-event", handler);
            return () => ipcRenderer.removeListener("aether:remote-play-event", handler);
        },
        installDriver: () => ipcRenderer.invoke("aether:remote-play-install-driver"),
        confirmControl: (displayName: string, userId: string) =>
            ipcRenderer.invoke("aether:remote-play-confirm-control", displayName, userId),
        openDesk: (id: number) => ipcRenderer.send("aether:remote-play-pad", "desk-open", id),
        applyDesk: (frame: Uint8Array) => ipcRenderer.send("aether:remote-play-pad", "desk-apply", frame),
        closeDesk: () => ipcRenderer.send("aether:remote-play-pad", "desk-close"),
    } satisfies RemotePlayPadApi,

    siteView: {
        open: (url: string) => ipcRenderer.invoke("aether:site-open", url),
        setBounds: (bounds) => ipcRenderer.send("aether:site-bounds", bounds),
        command: (command) => ipcRenderer.send("aether:site-command", command),
        goBack: () => ipcRenderer.send("aether:site-back"),
        close: () => ipcRenderer.send("aether:site-close"),
        onEvent: (listener: (event: SiteViewEvent) => void) => {
            const handler = (_event: IpcRendererEvent, event: SiteViewEvent): void => listener(event);
            ipcRenderer.on("aether:site-event", handler);
            return () => ipcRenderer.removeListener("aether:site-event", handler);
        },
    } satisfies SiteViewApi,

    activities: {
        configure: (config) => ipcRenderer.invoke("aether:activities-configure", config),
        getState: () => ipcRenderer.invoke("aether:activities-get-state"),
        onState: (listener) => {
            const handler = (_event: IpcRendererEvent, state: DesktopActivitiesState): void => listener(state);
            ipcRenderer.on("aether:activities-state", handler);
            return () => ipcRenderer.removeListener("aether:activities-state", handler);
        },
        searchGames: (query, limit) => ipcRenderer.invoke("aether:activities-search", query, limit),
        gameIcon: (game) => ipcRenderer.invoke("aether:activities-icon", game),
        gameCover: (game) => ipcRenderer.invoke("aether:activities-cover", game),
        prepareStream: (pid) => ipcRenderer.invoke("aether:activities-prepare-stream", pid),
        cancelStream: () => ipcRenderer.invoke("aether:activities-cancel-stream"),
    } satisfies DesktopActivitiesApi,

    globalShortcuts: {
        configure: (configuration: ShortcutConfiguration): Promise<ShortcutResult> =>
            ipcRenderer.invoke("aether:configure-global-shortcuts", configuration),
        onEvent: (listener: (event: ShortcutEvent) => void): (() => void) => {
            const handler = (_event: IpcRendererEvent, event: ShortcutEvent): void => listener(event);
            ipcRenderer.on("aether:global-shortcut", handler);
            return () => ipcRenderer.removeListener("aether:global-shortcut", handler);
        },
    },

    // Files shared directly with other people. Paths are only ever taken from File objects the user gave the page,
    // here rather than in the page, so the page cannot ask for any other file.
    directShare: {
        addFiles: (files: File[]) =>
            ipcRenderer.invoke(
                "aether:direct-share-add",
                files.map((file) => webUtils.getPathForFile(file) || null),
            ),
        classify: (files: File[]) =>
            ipcRenderer.invoke(
                "aether:direct-share-classify",
                files.map((file) => webUtils.getPathForFile(file) || null),
            ),
        pickFolder: () => ipcRenderer.invoke("aether:direct-share-pick-folder"),
        hash: (id: string, pieceSize: number) => ipcRenderer.invoke("aether:direct-share-hash", id, pieceSize),
        onHashProgress: (listener: (id: string, done: number) => void) => {
            const handler = (_event: IpcRendererEvent, id: string, done: number): void => listener(id, done);
            ipcRenderer.on("aether:direct-share-hash-progress", handler);
            return () => ipcRenderer.removeListener("aether:direct-share-hash-progress", handler);
        },
        read: (id: string, offset: number, length: number) =>
            ipcRenderer.invoke("aether:direct-share-read", id, offset, length),
        createDownload: (name, kind, files) =>
            ipcRenderer.invoke("aether:direct-share-create-download", name, kind, files),
        write: (id: string, offset: number, data: Uint8Array) =>
            ipcRenderer.invoke("aether:direct-share-write", id, offset, data),
        verify: (id: string, pieceSize: number, hashes: Uint8Array) =>
            ipcRenderer.invoke("aether:direct-share-verify", id, pieceSize, hashes),
        finish: (id: string) => ipcRenderer.invoke("aether:direct-share-finish", id),
        setState: (id: string, state: string) => ipcRenderer.invoke("aether:direct-share-set-state", id, state),
        list: () => ipcRenderer.invoke("aether:direct-share-list"),
        remove: (id: string) => ipcRenderer.invoke("aether:direct-share-remove", id),
        showInFolder: (id: string) => ipcRenderer.invoke("aether:direct-share-show", id),
        open: (id: string) => ipcRenderer.invoke("aether:direct-share-open", id),
        freeSpace: () => ipcRenderer.invoke("aether:direct-share-free-space"),
    } satisfies DirectShareApi,

    // Homeserver requests without a CORS preflight before each one; see homeserver-fetch.ts.
    homeserverFetch: {
        fetch: (request: HomeserverFetchRequest): Promise<HomeserverFetchResponse> =>
            ipcRenderer.invoke("aether:homeserver-fetch", request),
        abort: (id: string): void => ipcRenderer.send("aether:homeserver-fetch-abort", id),
    },

    // X.509 hardware-key IPC
    x509: {
        getUserCertificate: () => ipcRenderer.invoke("x509", "getUserCertificate"),
        listHardwareKeys: () => ipcRenderer.invoke("x509", "listHardwareKeys"),
        getKeyState: (serialNumber: string) => ipcRenderer.invoke("x509", "getKeyState", serialNumber),
        logIntoKey: (serialNumber: string, pin: string) => ipcRenderer.invoke("x509", "logIntoKey", serialNumber, pin),
        signData: (serialNumber: string, data: Uint8Array) =>
            ipcRenderer.invoke("x509", "signData", serialNumber, data),
    } satisfies X509Api,
});
