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
    "mediaSession",
    "showToast",
];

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
        keepAwake: () => ipcRenderer.invoke("aether:direct-share-keep-awake"),
        mediaUrl: (id: string) => `aether-media://direct-share/${id}`,
        setPieces: (id: string, pieceSize: number, pieces: Uint8Array) =>
            ipcRenderer.invoke("aether:direct-share-set-pieces", id, pieceSize, pieces),
        onWanted: (listener: (id: string, offsets: number[]) => void) => {
            const handler = (_event: IpcRendererEvent, id: string, offsets: number[]): void => listener(id, offsets);
            ipcRenderer.on("aether:direct-share-wanted", handler);
            return () => ipcRenderer.removeListener("aether:direct-share-wanted", handler);
        },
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
