/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventEmitter } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DesktopActivitiesConfig, DesktopActivitiesState } from "shared-types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { webContents } from "electron";

import {
    ActivitiesHost,
    answerGoLiveRequest,
    findGameWindow,
    iconRequest,
    PendingStream,
    pickSteamIcon,
    resolveGameIndexPath,
    steamLibraryCaches,
    type ActivitiesChild,
} from "./setupActivities.js";

vi.mock("electron", () => ({
    app: { getFileIcon: vi.fn() },
    desktopCapturer: { getSources: vi.fn() },
    ipcMain: { handle: vi.fn() },
    nativeImage: { createFromPath: vi.fn() },
    utilityProcess: { fork: vi.fn() },
    webContents: { fromFrame: vi.fn() },
}));

const ON: DesktopActivitiesConfig = {
    enabled: true,
    richPresence: true,
    media: true,
    overrides: { added: {}, renamed: {}, disabled: [] },
};

class FakeChild extends EventEmitter implements ActivitiesChild {
    public readonly sent: unknown[] = [];
    public killed = false;
    public postMessage(message: unknown): void {
        this.sent.push(message);
    }
    public kill(): boolean {
        this.killed = true;
        return true;
    }
}

describe("ActivitiesHost", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("starts the detection process when turned on and forwards its state", () => {
        const child = new FakeChild();
        const onState = vi.fn();
        const host = new ActivitiesHost(() => child, onState);
        host.configure(ON);
        expect(child.sent).toEqual([{ type: "configure", config: ON }]);
        const state = { games: [], candidates: [], richPresence: [], media: null, environment: {} };
        child.emit("message", { type: "state", state });
        expect(onState).toHaveBeenCalledWith(state);
        expect(host.current).toBe(state);
    });

    it("stops the process shortly after detection is turned off", () => {
        vi.useFakeTimers();
        const child = new FakeChild();
        const host = new ActivitiesHost(() => child, vi.fn());
        host.configure(ON);
        host.configure({ ...ON, enabled: false });
        expect(child.sent.at(-1)).toMatchObject({ type: "configure", config: { enabled: false } });
        vi.advanceTimersByTime(2500);
        expect(child.killed).toBe(true);
    });

    it("answers searches, even with detection off", async () => {
        const child = new FakeChild();
        const host = new ActivitiesHost(() => child, vi.fn());
        const results = host.search("hades", 5);
        const request = child.sent[0] as { id: number };
        child.emit("message", {
            type: "search-result",
            id: request.id,
            results: [{ id: "Q1", name: "Hades", popular: true }],
        });
        expect(await results).toEqual([{ id: "Q1", name: "Hades", popular: true }]);
    });

    it("restarts detection if the process dies while it should run", () => {
        vi.useFakeTimers();
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const children = [new FakeChild(), new FakeChild()];
        let n = 0;
        const host = new ActivitiesHost(() => children[n++], vi.fn());
        host.configure(ON);
        children[0].emit("exit", 1);
        vi.advanceTimersByTime(5000);
        expect(children[1].sent).toEqual([{ type: "configure", config: ON }]);
    });
});

describe("findGameWindow", () => {
    const sources = [
        { id: "screen:0:0", name: "Entire screen" },
        { id: "window:11:0", name: "Terminal" },
        { id: "window:22:0", name: "Factorio 2.0.12" },
    ] as Electron.DesktopCapturerSource[];

    it("only takes the window owned by the game's process, never one that just has its name", async () => {
        const lookup = {
            wayland: false,
            getWindowSources: async () => sources,
            pidOfWindow: (id: string) => (id === "window:11:0" ? 5 : 0),
        };
        expect((await findGameWindow(5, lookup))?.id).toBe("window:11:0");
        // "Factorio 2.0.12" belongs to another process: the picker opens instead of broadcasting it.
        expect(await findGameWindow(9, lookup)).toBeUndefined();
    });

    it("does not enumerate windows on Wayland", async () => {
        const getWindowSources = vi.fn(async () => sources);
        expect(await findGameWindow(5, { wayland: true, getWindowSources, pidOfWindow: () => 5 })).toBeUndefined();
        expect(getWindowSources).not.toHaveBeenCalled();
    });
});

describe("PendingStream", () => {
    it("hands the prepared source to one request within 15 seconds", () => {
        const pending = new PendingStream();
        const source = { id: "window:1:0", name: "Game" } as Electron.DesktopCapturerSource;
        pending.set(source, 1000);
        expect(pending.take(2000)).toBe(source);
        expect(pending.take(2000)).toBeUndefined();
        pending.set(source, 1000);
        expect(pending.take(20_000)).toBeUndefined();
    });
});

describe("answerGoLiveRequest", () => {
    const source = { id: "window:1:0", name: "Game" } as Electron.DesktopCapturerSource;
    const owner = {} as Electron.WebContents;
    const request = { frame: {} as Electron.WebFrameMain };

    it("answers a request from Aether's window with the prepared game window", () => {
        vi.mocked(webContents.fromFrame).mockReturnValue(owner);
        const pending = new PendingStream();
        pending.set(source);
        const callback = vi.fn();
        const selectAudio = vi.fn();
        expect(answerGoLiveRequest(pending, request, owner, callback, selectAudio)).toBe(true);
        expect(callback).toHaveBeenCalledWith({ video: source });
        expect(selectAudio).toHaveBeenCalledWith("window:1:0");
    });

    it("does not give the prepared window to another window's request, and drops it", () => {
        vi.mocked(webContents.fromFrame).mockReturnValue({} as Electron.WebContents);
        const pending = new PendingStream();
        pending.set(source);
        const callback = vi.fn();
        expect(answerGoLiveRequest(pending, request, owner, callback, vi.fn())).toBe(false);
        expect(callback).not.toHaveBeenCalled();
        expect(pending.take()).toBeUndefined();
    });

    it("forgets a prepared window when the share did not start", () => {
        vi.mocked(webContents.fromFrame).mockReturnValue(owner);
        const pending = new PendingStream();
        pending.set(source);
        pending.clear();
        expect(answerGoLiveRequest(pending, request, owner, vi.fn(), vi.fn())).toBe(false);
    });
});

describe("icons and paths", () => {
    it("asks for icons only of games detected running, and only with a Steam app id", () => {
        const state = {
            games: [{ exePath: "C:\\Games\\Hades\\Hades.exe" }],
        } as unknown as DesktopActivitiesState;
        expect(iconRequest({ exePath: "C:\\Games\\Hades\\Hades.exe", steamAppId: "1145360" }, state)).toEqual({
            exePath: "C:\\Games\\Hades\\Hades.exe",
            steamAppId: "1145360",
        });
        expect(iconRequest({ exePath: "\\\\attacker\\share\\x.exe", steamAppId: "../../etc" }, state)).toEqual({});
        expect(iconRequest({ exePath: "C:\\Games\\Hades\\Hades.exe" }, null)).toEqual({});
        expect(iconRequest(null, state)).toEqual({});
    });

    it("prefers the hash-named Steam icon, then the logo, then the header", () => {
        expect(pickSteamIcon(["header.jpg", "7807d6dcd71d8161465619b4f041794b0353a6d0.jpg"])).toBe(
            "7807d6dcd71d8161465619b4f041794b0353a6d0.jpg",
        );
        expect(pickSteamIcon(["header.jpg", "logo.png"])).toBe("logo.png");
        expect(pickSteamIcon(["library_600x900.jpg"])).toBeUndefined();
    });

    it("knows where Steam keeps its library cache, including Flatpak Steam", () => {
        expect(steamLibraryCaches("/home/a", "linux")).toContain(
            "/home/a/.var/app/com.valvesoftware.Steam/.local/share/Steam/appcache/librarycache",
        );
        expect(steamLibraryCaches("C:\\Users\\a", "win32", { "ProgramFiles(x86)": "D:\\PF" })[0]).toContain("PF");
    });

    it("finds the shipped game list from the environment or resources", async () => {
        const dir = await mkdtemp(path.join(tmpdir(), "aether-gi-"));
        const file = path.join(dir, "detect-index.json.gz");
        await writeFile(file, "x");
        expect(resolveGameIndexPath({ AETHER_GAME_INDEX: file }, "/nowhere")).toBe(file);
        expect(resolveGameIndexPath({}, "/nowhere")).toBeUndefined();
    });
});
