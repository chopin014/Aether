import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RemotePlayClipboard } from "./remote-play-clipboard.js";

vi.mock("electron", () => ({ clipboard: {}, ipcMain: {} }));

describe("RemotePlayClipboard", () => {
    let text: string;
    const system = {
        readText: vi.fn(async () => text),
        writeText: vi.fn(async (value: string) => {
            text = value.replaceAll("\n", "\r\n");
        }),
    };
    const changed = vi.fn();
    let remote: RemotePlayClipboard;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        text = "existing";
        remote = new RemotePlayClipboard(system, changed);
    });

    afterEach(() => {
        remote.stop();
        vi.useRealTimers();
    });

    it("polls once every 500 ms while any host is enabled and reports only changes", async () => {
        await vi.advanceTimersByTimeAsync(1000);
        expect(system.readText).not.toHaveBeenCalled();
        remote.setAccess("one", "host");
        remote.setAccess("two", "host");
        expect(system.readText).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(500);
        expect(changed).not.toHaveBeenCalled();
        text = "a copy";
        await vi.advanceTimersByTimeAsync(499);
        expect(changed).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(changed.mock.calls).toEqual([
            ["one", { text }],
            ["two", { text }],
        ]);
        text = "";
        await vi.advanceTimersByTimeAsync(500);
        expect(changed).toHaveBeenCalledTimes(2);
        remote.setAccess("one", null);
        remote.setAccess("two", null);
        system.readText.mockClear();
        await vi.advanceTimersByTimeAsync(1000);
        expect(system.readText).not.toHaveBeenCalled();
    });

    it("bounds text and suppresses echoes even if the system normalizes the text", async () => {
        remote.setAccess("host", "host");
        remote.setAccess("guest", "guest");
        await remote.write("host", "from a\nguest");
        expect(await remote.read("guest")).toBeNull();
        await vi.advanceTimersByTimeAsync(500);
        expect(changed).not.toHaveBeenCalled();
        text = "é".repeat(8193);
        await vi.advanceTimersByTimeAsync(500);
        expect(changed).toHaveBeenCalledExactlyOnceWith("host", { tooLarge: true });
        expect(await remote.read("guest")).toEqual({ tooLarge: true });
        await remote.write("host", text);
        expect(system.writeText).toHaveBeenCalledOnce();
    });

    it("refuses reads and writes once access is withdrawn", async () => {
        remote.setAccess("guest", "guest");
        expect(await remote.read("guest")).toEqual({ text: "existing" });
        remote.setAccess("guest", null);
        expect(await remote.read("guest")).toBeNull();
        await remote.write("guest", "changed");
        expect(system.writeText).not.toHaveBeenCalled();
    });

    it("drops a queued write if the session lost access before the clipboard became available", async () => {
        const ready = Promise.withResolvers<void>();
        system.writeText.mockImplementationOnce(() => ready.promise);
        remote.setAccess("first", "guest");
        remote.setAccess("second", "host");
        const first = remote.write("first", "permitted");
        const second = remote.write("second", "withdrawn");
        remote.setAccess("second", null);
        ready.resolve();
        await expect(first).resolves.toBe(true);
        await expect(second).resolves.toBe(false);
        expect(system.writeText).toHaveBeenCalledExactlyOnceWith("permitted");
    });
});
