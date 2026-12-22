import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app, ipcMain, type BrowserWindow, type Event } from "electron";

import { setupGracefulQuit } from "./graceful-quit.js";

vi.mock("electron", () => ({ app: new EventEmitter(), ipcMain: new EventEmitter() }));

describe("graceful quit", () => {
    const contents = { send: vi.fn(), isDestroyed: vi.fn(() => false), isCrashed: vi.fn(() => false), mainFrame: {} };
    const window = { isDestroyed: vi.fn(() => false), webContents: contents } as unknown as BrowserWindow;
    const event = (): Event => ({ preventDefault: vi.fn() }) as unknown as Event;
    let quit: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        quit = vi.fn();
        Object.assign(app, { quit });
    });
    afterEach(() => {
        app.removeAllListeners();
        ipcMain.removeAllListeners();
        vi.useRealTimers();
    });

    it("keeps the renderer alive until it acknowledges call cleanup", async () => {
        const handler = setupGracefulQuit(() => window);
        const quitting = event();
        app.emit("before-quit", quitting);
        expect(quitting.preventDefault).toHaveBeenCalledOnce();
        expect(handler.isWaiting()).toBe(true);
        expect(contents.send).toHaveBeenCalledWith("before-quit");
        expect(quit).not.toHaveBeenCalled();
        ipcMain.emit("quit-ready", { sender: contents, senderFrame: contents.mainFrame });
        await vi.advanceTimersByTimeAsync(0);
        expect(quit).toHaveBeenCalledOnce();
        expect(handler.isWaiting()).toBe(false);
        const resumed = event();
        app.emit("before-quit", resumed);
        expect(resumed.preventDefault).not.toHaveBeenCalled();
        expect(ipcMain.listenerCount("quit-ready")).toBe(0);
    });

    it("finishes the last work with the window before quitting", async () => {
        const work = Promise.withResolvers<void>();
        const beforeClosing = vi.fn(() => work.promise);
        setupGracefulQuit(() => window, undefined, beforeClosing);
        app.emit("before-quit", event());
        expect(beforeClosing).toHaveBeenCalledWith(window);
        ipcMain.emit("quit-ready", { sender: contents, senderFrame: contents.mainFrame });
        await vi.advanceTimersByTimeAsync(100);
        expect(quit).not.toHaveBeenCalled();
        work.reject(new Error("no window"));
        await vi.advanceTimersByTimeAsync(0);
        expect(quit).toHaveBeenCalledOnce();
    });

    it("ignores acknowledgements from another window or frame", () => {
        setupGracefulQuit(() => window);
        app.emit("before-quit", event());
        ipcMain.emit("quit-ready", { sender: {}, senderFrame: contents.mainFrame });
        ipcMain.emit("quit-ready", { sender: contents, senderFrame: {} });
        expect(quit).not.toHaveBeenCalled();
    });

    it("quits after five seconds if cleanup cannot finish and coalesces repeated quits", () => {
        setupGracefulQuit(() => window);
        app.emit("before-quit", event());
        app.emit("before-quit", event());
        expect(contents.send).toHaveBeenCalledOnce();
        vi.advanceTimersByTime(5_000);
        expect(quit).toHaveBeenCalledOnce();
        expect(ipcMain.listenerCount("quit-ready")).toBe(0);
    });

    it("does not wait if the main window has already closed", () => {
        setupGracefulQuit(() => null);
        const quitting = event();
        app.emit("before-quit", quitting);
        expect(quitting.preventDefault).not.toHaveBeenCalled();
    });

    it("does not wait for a crashed renderer", () => {
        contents.isCrashed.mockReturnValueOnce(true);
        setupGracefulQuit(() => window);
        const quitting = event();
        app.emit("before-quit", quitting);
        expect(quitting.preventDefault).not.toHaveBeenCalled();
    });

    it("does not wait for a frozen renderer, which it has stopped", () => {
        const discardHungRenderer = vi.fn(() => true);
        setupGracefulQuit(() => window, discardHungRenderer);
        const quitting = event();
        app.emit("before-quit", quitting);
        expect(discardHungRenderer).toHaveBeenCalledOnce();
        expect(quitting.preventDefault).not.toHaveBeenCalled();
        expect(contents.send).not.toHaveBeenCalled();
    });

    it("waits as usual when the renderer is not frozen", () => {
        const handler = setupGracefulQuit(
            () => window,
            () => false,
        );
        const quitting = event();
        app.emit("before-quit", quitting);
        expect(quitting.preventDefault).toHaveBeenCalledOnce();
        expect(handler.isWaiting()).toBe(true);
    });
});
