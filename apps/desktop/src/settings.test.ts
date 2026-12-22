import { afterEach, describe, expect, it, vi } from "vitest";

import { LastScreen } from "./last-screen.js";
import "./settings.js";

const { handlers, set } = vi.hoisted(() => ({
    handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
    set: vi.fn(),
}));

vi.mock("electron", () => ({
    ipcMain: { handle: (channel: string, handler: never) => handlers.set(channel, handler) },
}));
vi.mock("./tray.js", () => ({}));
vi.mock("./store.js", () => ({ default: { instance: { set } } }));
vi.mock("./auto-launch.js", () => ({ AutoLaunch: {} }));

describe("the setting that keeps other apps from capturing the window", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("removes the picture of the last screen when turned on", async () => {
        const forget = vi.fn(async () => {});
        vi.spyOn(LastScreen, "instance", "get").mockReturnValue({ forget } as unknown as LastScreen);
        vi.stubGlobal("process", { ...process, platform: "win32" });
        const write = handlers.get("setSettingValue")!;
        await write({}, "Electron.enableContentProtection", false);
        expect(forget).not.toHaveBeenCalled();
        await write({}, "Electron.enableContentProtection", true);
        expect(set).toHaveBeenLastCalledWith("enableContentProtection", true);
        expect(forget).toHaveBeenCalledTimes(1);
    });
});
