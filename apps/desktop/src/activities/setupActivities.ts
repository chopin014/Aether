/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    app,
    desktopCapturer,
    ipcMain,
    nativeImage,
    net,
    utilityProcess,
    webContents,
    type DesktopCapturerSource,
    type IpcMainInvokeEvent,
    type WebContents,
} from "electron";
import type { DesktopActivitiesConfig, DesktopActivitiesState, DesktopGameSearchResult } from "shared-types";

import type { ActivitiesHostRequest, ActivitiesHostResponse } from "./protocol.js";
import { findSteamCover } from "./gameCovers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** How long a prepared game window waits for the screen share request it was prepared for. */
const PENDING_STREAM_MS = 15_000;

/** The detection process as the main process sees it; a fake in tests. */
export interface ActivitiesChild {
    postMessage(message: ActivitiesHostRequest): void;
    on(event: "message", listener: (message: ActivitiesHostResponse) => void): unknown;
    on(event: "exit", listener: (code: number) => void): unknown;
    kill(): boolean;
}

/** Where the game list ships: next to the app's resources when packaged, or from the environment in development. */
export function resolveGameIndexPath(env = process.env, resourcesPath = process.resourcesPath): string | undefined {
    const candidates = [
        env.AETHER_GAME_INDEX,
        resourcesPath ? path.join(resourcesPath, "game-index", "detect-index.json.gz") : undefined,
        path.join(__dirname, "..", "..", "game-index", "detect-index.json.gz"),
    ];
    return candidates.find((candidate): candidate is string => !!candidate && existsSync(candidate));
}

/** Runs the detection process while it is needed and forwards its state. */
export class ActivitiesHost {
    private child?: ActivitiesChild;
    private state: DesktopActivitiesState | null = null;
    private config?: DesktopActivitiesConfig;
    private nextId = 0;
    private readonly pending = new Map<number, (results: DesktopGameSearchResult[]) => void>();

    public constructor(
        private readonly fork: () => ActivitiesChild,
        private readonly onState: (state: DesktopActivitiesState) => void,
    ) {}

    public get current(): DesktopActivitiesState | null {
        return this.state;
    }

    /** Start, reconfigure or stop detection. Turning it off stops the process, so nothing keeps running or in memory. */
    public configure(config: DesktopActivitiesConfig): void {
        this.config = config;
        if (!config.enabled) {
            if (this.child) {
                this.child.postMessage({ type: "configure", config });
                this.stopSoon();
            }
            return;
        }
        this.ensureChild().postMessage({ type: "configure", config });
    }

    public search(query: string, limit: number): Promise<DesktopGameSearchResult[]> {
        const id = ++this.nextId;
        const answered = new Promise<DesktopGameSearchResult[]>((resolve) => this.pending.set(id, resolve));
        this.ensureChild().postMessage({ type: "search", id, query, limit });
        return answered;
    }

    private stopTimer?: NodeJS.Timeout;

    /** Stop after the "off" state has been delivered; searches keep it alive briefly. */
    private stopSoon(): void {
        clearTimeout(this.stopTimer);
        this.stopTimer = setTimeout(() => {
            if (this.config?.enabled || this.pending.size > 0) return;
            this.child?.kill();
            this.child = undefined;
        }, 2000);
        this.stopTimer.unref?.();
    }

    private ensureChild(): ActivitiesChild {
        clearTimeout(this.stopTimer);
        if (this.child) return this.child;
        const child = this.fork();
        child.on("message", (message) => {
            if (message.type === "state") {
                this.state = message.state;
                this.onState(message.state);
            } else if (message.type === "search-result") {
                this.pending.get(message.id)?.(message.results);
                this.pending.delete(message.id);
                if (!this.config?.enabled) this.stopSoon();
            }
        });
        child.on("exit", (code) => {
            if (this.child !== child) return;
            this.child = undefined;
            for (const answer of this.pending.values()) answer([]);
            this.pending.clear();
            // Restart detection if the process died while it was supposed to run.
            if (this.config?.enabled && code !== 0) {
                console.warn(`Game detection process stopped (code ${code}); restarting`);
                setTimeout(() => this.config?.enabled && this.configure(this.config), 5000).unref?.();
            }
        });
        this.child = child;
        if (this.config && !this.config.enabled) this.stopSoon();
        return child;
    }
}

/** The part of electron-native-screenshare used to tell which process owns a window. */
interface NativeWindowPid {
    isAvailable(): boolean;
    getPidFromWindowHandle(handle: number): number;
}

/** What the window lookups need from Electron and the native module; injected for tests. */
export interface WindowLookup {
    wayland: boolean;
    getWindowSources(): Promise<DesktopCapturerSource[]>;
    pidOfWindow(sourceId: string): number | undefined;
}

/**
 * Find the game's window among the screen share sources: only a window owned by the game's own process counts. A
 * title match could be any window (a browser tab about the game), and it would be broadcast without a picker, so
 * without a verified owner the normal picker opens instead. Wayland cannot enumerate windows either.
 */
export async function findGameWindow(pid: number, lookup: WindowLookup): Promise<DesktopCapturerSource | undefined> {
    if (lookup.wayland) return undefined;
    const sources = (await lookup.getWindowSources()).filter((s) => s.id.startsWith("window:"));
    return sources.find((s) => lookup.pidOfWindow(s.id) === pid);
}

/** One prepared Go Live source, consumed by the next screen share request. */
export class PendingStream {
    private pending?: { source: DesktopCapturerSource; until: number };

    public set(source: DesktopCapturerSource, now = Date.now()): void {
        this.pending = { source, until: now + PENDING_STREAM_MS };
    }

    /** Forget the prepared source, when starting the share failed. */
    public clear(): void {
        this.pending = undefined;
    }

    /** The prepared source, if it has not expired; using it clears it. */
    public take(now = Date.now()): DesktopCapturerSource | undefined {
        const pending = this.pending;
        this.pending = undefined;
        return pending && pending.until >= now ? pending.source : undefined;
    }
}

/**
 * Answer a screen share request with the prepared Go Live window, if there is one and the request comes from Aether's
 * own window (or the call frame inside it). The prepared window is used up either way.
 */
export function answerGoLiveRequest(
    pending: PendingStream,
    request: Pick<Electron.DisplayMediaRequestHandlerHandlerRequest, "frame">,
    owner: WebContents | undefined,
    callback: (streams: { video: DesktopCapturerSource }) => void,
    selectAudio: (sourceId: string) => void,
): boolean {
    const source = pending.take();
    const from = request.frame ? webContents.fromFrame(request.frame) : undefined;
    if (!source || !owner || from !== owner) return false;
    // The game's own sound goes with its picture when the call asked for audio, as with the normal picker.
    selectAudio(source.id);
    callback({ video: source });
    return true;
}

/** Steam library cache folders on this machine (local copies of each game's icon and art). */
export function steamLibraryCaches(home = homedir(), platform = process.platform, env = process.env): string[] {
    if (platform === "win32") {
        return [path.join(env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam", "appcache", "librarycache")];
    }
    if (platform === "darwin")
        return [path.join(home, "Library", "Application Support", "Steam", "appcache", "librarycache")];
    return [
        path.join(home, ".local", "share", "Steam", "appcache", "librarycache"),
        path.join(home, ".steam", "steam", "appcache", "librarycache"),
        path.join(
            home,
            ".var",
            "app",
            "com.valvesoftware.Steam",
            ".local",
            "share",
            "Steam",
            "appcache",
            "librarycache",
        ),
    ];
}

/** Pick the icon file in a Steam library cache folder: the hash-named icon, else the logo, else the header. */
export function pickSteamIcon(files: string[]): string | undefined {
    return (
        files.find((f) => /^[0-9a-f]{40}\.(jpg|png)$/i.test(f)) ??
        files.find((f) => f === "logo.png") ??
        files.find((f) => f === "header.jpg")
    );
}

/**
 * What the renderer may ask an icon for: a Steam app id, and a program path only when it is a game detected running
 * now. Any other path is dropped: reading the icon of an arbitrary path would let a compromised renderer probe the
 * disk, and on Windows a network path makes the system sign in to whatever server it names.
 */
export function iconRequest(
    game: unknown,
    state: DesktopActivitiesState | null,
): { exePath?: string; steamAppId?: string } {
    if (!game || typeof game !== "object") return {};
    const { exePath, steamAppId } = game as Record<string, unknown>;
    return {
        ...(typeof steamAppId === "string" && /^\d{1,10}$/.test(steamAppId) ? { steamAppId } : {}),
        ...(typeof exePath === "string" && state?.games.some((g) => g.exePath === exePath) ? { exePath } : {}),
    };
}

/** The game's icon from local files only: Steam's library cache, else the executable's own icon. */
export async function gameIcon(game: { exePath?: string; steamAppId?: string }): Promise<string | null> {
    if (game.steamAppId && /^\d+$/.test(game.steamAppId)) {
        for (const cache of steamLibraryCaches()) {
            const dir = path.join(cache, game.steamAppId);
            const file = pickSteamIcon(await readdir(dir).catch(() => []));
            if (file) {
                const image = nativeImage.createFromPath(path.join(dir, file));
                if (!image.isEmpty()) return image.resize({ width: 128, height: 128, quality: "best" }).toDataURL();
            }
        }
    }
    if (game.exePath && process.platform !== "linux") {
        const image = await app.getFileIcon(game.exePath, { size: "large" }).catch(() => undefined);
        if (image && !image.isEmpty()) return image.toDataURL();
    }
    return null;
}

/** Covers are stored at this size: sharp at the largest size profiles show them (104 px wide), and small. */
const COVER_WIDTH = 300;
const COVER_HEIGHT = 450;

/** A game's portrait cover as a JPEG data URL, scaled and cropped to 2:3, or null when there is none. */
export async function gameCover(game: { steamAppId?: string }): Promise<string | null> {
    if (!game.steamAppId) return null;
    const bytes = await findSteamCover(game.steamAppId, {
        caches: steamLibraryCaches(),
        fetch: (url, init) => net.fetch(url, init),
    });
    if (!bytes) return null;
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) return null;
    // Crop to 2:3 around the centre first, so art in another shape is not squashed.
    const { width, height } = image.getSize();
    const cropWidth = Math.min(width, Math.round((height * 2) / 3));
    const cropHeight = Math.min(height, Math.round((width * 3) / 2));
    const cropped = image.crop({
        x: Math.floor((width - cropWidth) / 2),
        y: Math.floor((height - cropHeight) / 2),
        width: cropWidth,
        height: cropHeight,
    });
    const jpeg = cropped.resize({ width: COVER_WIDTH, height: COVER_HEIGHT, quality: "best" }).toJPEG(85);
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}

/**
 * Wire game detection into the app: the detection process, its IPC, game icons and one-click Go Live. Returns the
 * function the display media handler calls to answer a prepared Go Live request.
 */
export function setupActivities(owner: () => WebContents | undefined): {
    answerGoLive: (
        request: Pick<Electron.DisplayMediaRequestHandlerHandlerRequest, "frame">,
        callback: (streams: { video: DesktopCapturerSource }) => void,
        selectAudio: (sourceId: string) => void,
    ) => boolean;
} {
    const indexPath = resolveGameIndexPath();
    const host = new ActivitiesHost(
        () =>
            utilityProcess.fork(path.join(__dirname, "activities-host.js"), indexPath ? [indexPath] : [], {
                serviceName: "Aether game detection",
            }),
        (state) => owner()?.send("aether:activities-state", state),
    );
    const pendingStream = new PendingStream();
    let nativeCapture: NativeWindowPid | null | undefined;
    const lookup: WindowLookup = {
        wayland:
            process.platform === "linux" &&
            (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY),
        getWindowSources: () =>
            desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 320, height: 180 } }),
        pidOfWindow(sourceId) {
            if (nativeCapture === undefined) {
                try {
                    const native = createRequire(import.meta.url)("electron-native-screenshare") as NativeWindowPid;
                    nativeCapture = native.isAvailable() ? native : null;
                } catch {
                    nativeCapture = null;
                }
            }
            const handle = Number(sourceId.split(":")[1]);
            try {
                return nativeCapture && Number.isFinite(handle)
                    ? nativeCapture.getPidFromWindowHandle(handle)
                    : undefined;
            } catch {
                return undefined;
            }
        },
    };

    const fromOwner = (event: IpcMainInvokeEvent): boolean =>
        event.sender === owner() && event.senderFrame === event.sender.mainFrame;

    ipcMain.handle("aether:activities-configure", (event, config: DesktopActivitiesConfig) => {
        if (fromOwner(event)) host.configure(config);
    });
    ipcMain.handle("aether:activities-get-state", (event) => (fromOwner(event) ? host.current : null));
    ipcMain.handle("aether:activities-search", (event, query: string, limit?: number) =>
        fromOwner(event) && typeof query === "string"
            ? host.search(query.slice(0, 100), Math.min(limit ?? 20, 50))
            : [],
    );
    ipcMain.handle("aether:activities-cover", (event, game: { steamAppId?: unknown }) =>
        fromOwner(event) && typeof game?.steamAppId === "string" ? gameCover({ steamAppId: game.steamAppId }) : null,
    );
    ipcMain.handle("aether:activities-icon", (event, game: unknown) =>
        fromOwner(event) ? gameIcon(iconRequest(game, host.current)) : null,
    );
    ipcMain.handle("aether:activities-prepare-stream", async (event, pid: number) => {
        if (!fromOwner(event) || typeof pid !== "number") return null;
        const game = host.current?.games.find((g) => g.pid === pid);
        if (!game) return null;
        const source = await findGameWindow(pid, lookup).catch(() => undefined);
        if (!source) return null;
        pendingStream.set(source);
        return { sourceId: source.id, name: source.name };
    });
    ipcMain.handle("aether:activities-cancel-stream", (event) => {
        if (fromOwner(event)) pendingStream.clear();
    });

    return {
        answerGoLive: (request, callback, selectAudio) =>
            answerGoLiveRequest(pendingStream, request, owner(), callback, selectAudio),
    };
}
