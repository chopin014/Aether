import { execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { accessSync, constants, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import type { RemotePlayPadEvent } from "shared-types";

import {
    encodePointerSource,
    helperPath,
    parsePointerCursor,
    RemotePlayPads,
    setupRemotePlayPads,
    type Helper,
} from "./remote-play-pads.js";

const { handlers, listeners } = vi.hoisted(() => ({
    handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
}));
vi.mock("electron", () => ({
    app: { isPackaged: false, on: vi.fn() },
    ipcMain: {
        handle: vi.fn((channel, callback) => handlers.set(channel, callback)),
        removeHandler: vi.fn(),
        on: vi.fn((channel, callback) => listeners.set(channel, callback)),
        removeAllListeners: vi.fn(),
    },
    nativeImage: { createFromBitmap: vi.fn(() => ({ toPNG: () => Buffer.from([1, 2, 3]) })) },
    screen: {},
    powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
    globalShortcut: { register: vi.fn(() => true), unregister: vi.fn() },
    dialog: { showMessageBox: vi.fn() },
    BrowserWindow: { fromWebContents: vi.fn() },
    Notification: Object.assign(
        vi.fn(() => ({ show: vi.fn() })),
        { isSupported: () => true },
    ),
}));
vi.mock("./tray.js", () => ({ setRemoteControlStop: vi.fn() }));

/** A helper that records frames and answers as told. */
class FakeHelper extends EventEmitter {
    public readonly stdin = new PassThrough();
    public readonly stdout = new PassThrough();
    public readonly frames: number[][] = [];
    public exitCode: number | null = null;
    public signalCode: string | null = null;
    public kill = vi.fn();

    public constructor() {
        super();
        this.stdin.on("data", (chunk: Buffer) => {
            for (let i = 0; i < chunk.byteLength; i += 16) this.frames.push([...chunk.subarray(i, i + 16)]);
        });
    }

    public reply(kind: number, seat: number, code = 0): void {
        this.stdout.write(Buffer.from([kind, seat, code & 0xff, code >> 8]));
    }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

function fixture(platform: NodeJS.Platform = "linux", source?: () => { id: string; display_id: string } | "wayland") {
    const events: RemotePlayPadEvent[] = [];
    const helpers: FakeHelper[] = [];
    const pads = new RemotePlayPads(
        (event) => events.push(event),
        () => {
            const helper = new FakeHelper();
            helpers.push(helper);
            return helper as unknown as Helper;
        },
        platform,
        source,
    );
    return { pads, events, helpers };
}

const STATE = Uint8Array.from([0x00, 0x10, 1, 0, 2, 0, 3, 0, 4, 0, 5, 6, 0, 0]);

describe("RemotePlayPads", () => {
    it("decodes split rumble replies only for the helper's current open", async () => {
        const { pads, helpers, events } = fixture();
        const status = pads.status();
        const [helper] = helpers;
        helper.reply(0, 0);
        await status;
        pads.openSeat(2, 11);
        helper.reply(1, 2);
        pads.closeSeat(2);
        pads.openSeat(2, 12);
        helper.reply(5, 2, 0xff00);
        helper.reply(1, 2);
        helper.stdout.write(Buffer.from([5, 2, 128]));
        expect(events).toHaveLength(2);
        helper.stdout.write(Buffer.from([255, 5, 2, 0, 0, 5, 3, 255, 255]));
        expect(events.slice(2)).toEqual([
            { type: "rumble", seat: 2, id: 12, strong: 128, weak: 255 },
            { type: "rumble", seat: 2, id: 12, strong: 0, weak: 0 },
        ]);
        pads.stop();
    });

    it("says why other systems have no controllers yet", async () => {
        expect(await fixture("darwin").pads.status()).toEqual({ available: false, problem: "unsupported_os" });
    });

    it("reports a missing driver on Windows only, and looks again next time", async () => {
        const windows = fixture("win32");
        const first = windows.pads.status();
        windows.helpers[0].reply(0, 0, 2);
        expect(await first).toEqual({ available: false, problem: "missing_driver" });
        const second = windows.pads.status();
        windows.helpers[1].reply(0, 0, 0);
        expect(await second).toEqual({ available: true });

        const linux = fixture("linux");
        const status = linux.pads.status();
        linux.helpers[0].reply(0, 0, 2);
        expect(await status).toEqual({ available: false, problem: "helper_failed" });
    });

    it("reports a helper without access to uinput, and tries again next time", async () => {
        const { pads, helpers } = fixture();
        const first = pads.status();
        helpers[0].reply(0, 0, 13);
        expect(await first).toEqual({ available: false, problem: "no_permission" });
        const second = pads.status();
        expect(helpers).toHaveLength(2);
        helpers[1].reply(0, 0, 0);
        expect(await second).toEqual({ available: true });
    });

    it("opens, drives and closes seats in order, ignoring anything malformed", async () => {
        const { pads, helpers, events } = fixture();
        const status = pads.status();
        helpers[0].reply(0, 0, 0);
        await status;

        pads.openSeat(2, 1);
        pads.apply(2, STATE);
        pads.apply(3, STATE);
        pads.apply(2, STATE.subarray(1));
        pads.apply(2, [...STATE]);
        pads.openSeat(5, 2);
        pads.openSeat(2.5, 3);
        pads.openSeat(3, -1);
        pads.openSeat(3, "4");
        pads.renew();
        pads.closeSeat(2);
        pads.closeSeat(2);
        await settle();
        expect(helpers[0].frames.map((frame) => frame.slice(0, 2))).toEqual([
            [1, 2],
            [2, 2],
            [4, 0],
            [3, 2],
        ]);
        expect(helpers[0].frames[1].slice(2)).toEqual([...STATE]);

        // Answers about a seat closed since, or never opened, are not passed on.
        helpers[0].reply(1, 2);
        helpers[0].reply(2, 3);
        await settle();
        expect(events).toEqual([]);
    });

    it("does not renew when no controller is open", async () => {
        const { pads, helpers } = fixture();
        const status = pads.status();
        helpers[0].reply(0, 0, 0);
        await status;
        pads.renew();
        await settle();
        expect(helpers[0].frames).toEqual([]);
    });

    it("opens a seat requested before the helper was ready, unless it closed meanwhile", async () => {
        const { pads, helpers } = fixture();
        pads.openSeat(2, 1);
        pads.openSeat(3, 2);
        pads.closeSeat(3);
        helpers[0].reply(0, 0, 0);
        await settle();
        expect(helpers[0].frames.map((frame) => frame.slice(0, 2))).toEqual([
            [3, 3],
            [1, 2],
        ]);
    });

    it("passes on the latest state given while the helper started, right after its open", async () => {
        const { pads, helpers } = fixture();
        pads.openSeat(2, 1);
        pads.apply(2, new Uint8Array(STATE.byteLength));
        pads.apply(2, STATE);
        expect(helpers[0].frames).toEqual([]);
        helpers[0].reply(0, 0, 0);
        await settle();
        expect(helpers[0].frames.map((frame) => frame.slice(0, 2))).toEqual([
            [1, 2],
            [2, 2],
        ]);
        expect(helpers[0].frames[1].slice(2)).toEqual([...STATE]);
    });

    it("fails a seat when controllers are unavailable", async () => {
        const { pads, helpers, events } = fixture();
        pads.openSeat(2, 1);
        helpers[0].reply(0, 0, 1);
        await settle();
        expect(events).toEqual([{ type: "failed", seat: 2, id: 1 }]);
    });

    it("reports lost controllers when the helper dies, and stops it with the renderer", async () => {
        const { pads, helpers, events } = fixture();
        const status = pads.status();
        helpers[0].reply(0, 0, 0);
        await status;
        pads.openSeat(2, 1);
        helpers[0].emit("exit", 1);
        expect(events).toEqual([{ type: "lost" }]);

        const again = pads.status();
        helpers[1].reply(0, 0, 0);
        await again;
        const ended = vi.fn();
        helpers[1].stdin.on("finish", ended);
        pads.stop();
        await settle();
        expect(ended).toHaveBeenCalled();
    });

    it("reads each helper's replies on their own, ignoring a replaced helper", async () => {
        const { pads, helpers, events } = fixture();
        const status = pads.status();
        helpers[0].reply(0, 0, 0);
        await status;
        pads.openSeat(2, 1);
        helpers[0].emit("exit", 1);
        const again = pads.status();
        // The old helper's last words arrive after the new one started: half a reply, then a whole one.
        helpers[0].stdout.write(Buffer.from([1, 2]));
        helpers[0].reply(2, 3);
        helpers[1].reply(0, 0, 0);
        const result = await Promise.race([again, new Promise((resolve) => setTimeout(() => resolve("pending"), 50))]);
        expect(result).toEqual({ available: true });
        expect(events).toEqual([{ type: "lost" }]);
    });

    it("does not let a helper that failed to start fail a seat opened again with the next one", async () => {
        const { pads, helpers, events } = fixture();
        pads.openSeat(2, 1);
        // The first helper dies before it is ready; the seat is asked for again at once and a second helper starts.
        helpers[0].emit("exit", 1);
        pads.openSeat(2, 2);
        helpers[1].reply(0, 0, 0);
        await settle();
        expect(events.filter((event) => event.type === "failed")).toEqual([]);
        expect(helpers[1].frames.map((frame) => frame.slice(0, 2))).toEqual([[1, 2]]);
    });

    it("matches each answer to the open that asked for it", async () => {
        const { pads, helpers, events } = fixture();
        const status = pads.status();
        helpers[0].reply(0, 0, 0);
        await status;
        // A seat is opened, closed and opened again before the helper answers the first open: it failed.
        pads.openSeat(2, 1);
        pads.closeSeat(2);
        pads.openSeat(2, 2);
        helpers[0].reply(2, 2);
        await settle();
        expect(events).toEqual([]);
        pads.apply(2, STATE);
        helpers[0].reply(1, 2);
        await settle();
        expect(events).toEqual([{ type: "opened", seat: 2, id: 2 }]);
        expect(helpers[0].frames.map((frame) => frame.slice(0, 2)).at(-1)).toEqual([2, 2]);
    });

    it("says when the helper put an open seat's controller at rest by itself", async () => {
        const { pads, helpers, events } = fixture();
        const status = pads.status();
        helpers[0].reply(0, 0, 0);
        await status;
        pads.openSeat(2, 7);
        helpers[0].reply(1, 2);
        helpers[0].reply(4, 2);
        // Not for a seat that is not open.
        helpers[0].reply(4, 3);
        await settle();
        expect(events).toEqual([
            { type: "opened", seat: 2, id: 7 },
            { type: "rested", seat: 2, id: 7 },
        ]);
    });

    it("does not pass on a rest of a seat's controller closed since", async () => {
        const { pads, helpers, events } = fixture();
        const status = pads.status();
        helpers[0].reply(0, 0, 0);
        await status;
        pads.openSeat(2, 1);
        helpers[0].reply(1, 2);
        // The helper rested seat 2 before reading its close and reopen.
        pads.closeSeat(2);
        pads.openSeat(2, 2);
        helpers[0].reply(4, 2);
        helpers[0].reply(3, 2);
        helpers[0].reply(1, 2);
        await settle();
        expect(events).toEqual([
            { type: "opened", seat: 2, id: 1 },
            { type: "opened", seat: 2, id: 2 },
        ]);
    });

    it("fails a seat waiting on a helper that never became ready", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const { pads, events } = fixture();
            pads.openSeat(2, 1);
            await vi.advanceTimersByTimeAsync(5000);
            expect(events).toEqual([{ type: "failed", seat: 2, id: 1 }]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("does not let a helper that never answered stop the one after it", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const { pads, helpers } = fixture();
            const first = pads.status();
            // The page reloads before the first helper answers; the new page starts another.
            pads.stop();
            const second = pads.status();
            helpers[1].reply(0, 0, 0);
            await vi.advanceTimersByTimeAsync(10);
            expect(await second).toEqual({ available: true });
            await vi.advanceTimersByTimeAsync(5000);
            expect(await first).toEqual({ available: false, problem: "helper_failed" });
            expect(helpers[1].stdin.writableEnded).toBe(false);
            expect(helpers[1].kill).not.toHaveBeenCalled();
            pads.openSeat(2, 1);
            await vi.advanceTimersByTimeAsync(10);
            expect(helpers[1].frames.map((frame) => frame.slice(0, 2))).toEqual([[1, 2]]);
        } finally {
            vi.useRealTimers();
        }
    });

    it("installs IPC that only the main frame of its renderer may use", async () => {
        const owner = Object.assign(new EventEmitter(), {
            mainFrame: {},
            isDestroyed: () => false,
            send: vi.fn(),
        });
        const helpers: FakeHelper[] = [];
        setupRemotePlayPads(owner as unknown as WebContents, () => {
            const helper = new FakeHelper();
            helpers.push(helper);
            return helper as unknown as Helper;
        });
        const status = handlers.get("aether:remote-play-status")!;
        await expect(async () => status({ sender: owner, senderFrame: {} })).rejects.toThrow();
        const pending = status({ sender: owner, senderFrame: owner.mainFrame }) as Promise<unknown>;
        helpers[0].reply(0, 0, 0);
        expect(await pending).toEqual({ available: true });

        const pad = listeners.get("aether:remote-play-pad")!;
        pad({ sender: {}, senderFrame: owner.mainFrame }, "open", 2, 1);
        pad({ sender: owner, senderFrame: owner.mainFrame }, "open", 3, 2, "dualshock4");
        pad({ sender: owner, senderFrame: owner.mainFrame }, "open", 4, 3, "unsupported");
        await settle();
        expect(helpers[0].frames.map((frame) => frame.slice(0, 3))).toEqual([[1, 3, 1]]);

        helpers[0].reply(1, 3);
        await settle();
        expect(owner.send).toHaveBeenCalledWith("aether:remote-play-event", { type: "opened", seat: 3, id: 2 });

        owner.emit("render-process-gone");
        await settle();
        expect(helpers[0].stdin.writableEnded).toBe(true);
    });

    it("asks the host before the page may make a keyboard and mouse, and only for its main frame", async () => {
        const owner = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send: vi.fn() });
        const helpers: FakeHelper[] = [];
        const confirm = vi.fn(async () => true);
        const stopKey = { register: vi.fn(async () => true), unregister: vi.fn() };
        const pads = setupRemotePlayPads(
            owner as unknown as WebContents,
            () => {
                const helper = new FakeHelper();
                helpers.push(helper);
                return helper as unknown as Helper;
            },
            undefined,
            "linux",
            { confirm, stopKey, setTrayStop: vi.fn() },
        );
        const ask = handlers.get("aether:remote-play-confirm-control")!;
        await expect(async () => ask({ sender: owner, senderFrame: {} }, "Bob", "@bob:example.org")).rejects.toThrow();
        expect(confirm).not.toHaveBeenCalled();
        expect(await ask({ sender: owner, senderFrame: owner.mainFrame }, "Bob", "@bob:example.org")).toBe(true);
        expect(pads.isArmed).toBe(true);

        const pad = listeners.get("aether:remote-play-pad")!;
        pad({ sender: owner, senderFrame: owner.mainFrame }, "desk-close");
        expect(pads.isArmed).toBe(false);
        expect(stopKey.unregister).toHaveBeenCalledOnce();
    });

    it("finds the bundled helper in the app's resources", () => {
        const resources = path.join("Aether", "resources");
        expect(helperPath(resources, "linux")).toBe(path.join(resources, "native", "remote-play", "aether-pad"));
        expect(helperPath(resources, "win32")).toBe(path.join(resources, "native", "remote-play", "aether-pad.exe"));
        expect(helperPath(undefined, "linux")).toBe(
            path.join(path.dirname(helperPath(undefined, "win32")), "aether-pad"),
        );
        expect(path.basename(path.dirname(helperPath(undefined, "linux")))).toBe("native-pad");
    });

    it("installs the driver only for its renderer, and only on Windows", async () => {
        const owner = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false, send: vi.fn() });
        const install = vi.fn(async () => "installed" as const);
        setupRemotePlayPads(
            owner as unknown as WebContents,
            () => new FakeHelper() as unknown as Helper,
            install,
            "win32",
        );
        const handler = handlers.get("aether:remote-play-install-driver")!;
        await expect(async () => handler({ sender: owner, senderFrame: {} })).rejects.toThrow();
        expect(install).not.toHaveBeenCalled();
        expect(await handler({ sender: owner, senderFrame: owner.mainFrame })).toBe("installed");
        expect(install).toHaveBeenCalledOnce();

        setupRemotePlayPads(
            owner as unknown as WebContents,
            () => new FakeHelper() as unknown as Helper,
            install,
            "linux",
        );
        expect(
            await handlers.get("aether:remote-play-install-driver")!({ sender: owner, senderFrame: owner.mainFrame }),
        ).toBe("failed");
        expect(install).toHaveBeenCalledOnce();
    });
});

/** A 46-byte keyboard and mouse frame holding the given HID usages and buttons, moving by the given amounts. */
function deskFrame(usages: number[], buttons = 0, dx = 0, dy = 0, wheel = 0): Uint8Array {
    const frame = new Uint8Array(46);
    for (const usage of usages) frame[usage >> 3] |= 1 << (usage & 7);
    frame[32] = buttons;
    const view = new DataView(frame.buffer);
    view.setInt16(34, dx, true);
    view.setInt16(36, dy, true);
    view.setInt16(38, wheel, true);
    return frame;
}

const KEY_W = 0x1a;
const ESCAPE = 0x29;
const CTRL = 0xe0;
const SHIFT = 0xe1;
const ALT = 0xe2;
/** Desk frames sent to a helper: operation and the payload bytes after the seat. */
const deskFrames = (helper: FakeHelper): number[][] =>
    helper.frames.filter((frame) => frame[1] === 1).map((frame) => [frame[0], ...frame.slice(2, 6)]);

describe("RemotePlayPads keyboard and mouse", () => {
    async function ready(platform: NodeJS.Platform = "linux"): Promise<ReturnType<typeof fixture>> {
        const result = fixture(platform);
        const status = result.pads.status();
        result.helpers[0].reply(0, 0, 0);
        await status;
        return result;
    }

    it.skipIf(process.platform !== "linux")("maps surface pixels into a negatively offset virtual desktop", () => {
        const directory = mkdtempSync(path.join(tmpdir(), "aether-pointer-"));
        const binary = path.join(directory, "coordinates");
        execFileSync(
            "cc",
            [
                "-Wall",
                "-Wextra",
                "-Werror",
                "-x",
                "c",
                "-I",
                path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native"),
                "-",
                "-o",
                binary,
            ],
            {
                input: `
#include <assert.h>
#include "aether-pointer.h"
static int screen_pixel(int absolute) { return absolute * 4480 / 65536 - 2560; }
int main(void) {
    assert(screen_pixel(pointer_axis(0, -2560, 2560, -2560, 4480)) == -2560);
    assert(screen_pixel(pointer_axis(65535, -2560, 2560, -2560, 4480)) == -1);
    assert(screen_pixel(pointer_axis(32768, -2400, 1200, -2560, 4480)) == -1800);
    assert(screen_pixel(pointer_axis(32768, -1900, 1000, -2560, 4480)) == -1400);
    assert(pointer_axis(0, -2561, 1200, -2560, 4480) == -1);
    return 0;
}`,
            },
        );
        expect(() => execFileSync(binary)).not.toThrow();
    });

    it("uses a physical point on the selected Windows display at mixed DPI", () => {
        const toPhysical = vi.fn(() => ({ x: -1440, y: 900 }));
        const displays = [
            { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
            { id: 7, bounds: { x: -1920, y: 120, width: 1920, height: 1200 } },
        ] as Electron.Display[];
        const screen = { getAllDisplays: () => displays, dipToScreenPoint: toPhysical };
        const frame = Buffer.from(encodePointerSource({ id: "screen:1:0", display_id: "7" }, "win32", screen)!);
        expect(toPhysical).toHaveBeenCalledWith({ x: -960, y: 720 });
        expect([frame[0], frame.readInt32LE(1), frame.readInt32LE(5)]).toEqual([3, -1440, 900]);
        expect(encodePointerSource({ id: "screen:1:0", display_id: "" }, "win32", screen)).toBeNull();
        expect(encodePointerSource({ id: "window:invalid:0", display_id: "" }, "win32", screen)).toBeNull();
        expect(
            Buffer.from(
                encodePointerSource({ id: "window:4294967298:0", display_id: "" }, "win32", screen)!,
            ).readBigUInt64LE(1),
        ).toBe(4294967298n);
    });

    it("checks the cursor payload dimensions, hotspot and length", () => {
        expect(parsePointerCursor(Buffer.from([0]))).toEqual({ status: "unavailable" });
        expect(parsePointerCursor(Buffer.from([1]))).toEqual({ status: "hidden" });
        expect(parsePointerCursor(Buffer.from([2, 1, 1, 0, 0, 10, 20, 30, 255]))).toMatchObject({
            status: "visible",
            shape: { png: "AQID", x: 0, y: 0 },
        });
        expect(parsePointerCursor(Buffer.from([2, 65, 1, 0, 0]))).toBeNull();
        expect(parsePointerCursor(Buffer.from([2, 1, 1, 0, 1, 10, 20, 30, 255]))).toBeNull();
        expect(parsePointerCursor(Buffer.from([2, 1, 1, 0, 0, 0]))).toBeNull();
    });

    it("waits for a complete cursor reply and sends absolute motion before the click", async () => {
        const source = { id: "window:1234:0", display_id: "" };
        const { pads, helpers, events } = fixture("linux", () => source);
        const status = pads.status();
        const [helper] = helpers;
        helper.reply(0, 0);
        await status;
        pads.arm();
        pads.openDesk(1);
        helper.reply(1, 1);
        expect(deskFrames(helper).at(-1)).toEqual([11, 1, 210, 4, 0]);
        helper.reply(5, 1, 9);
        helper.stdout.write(Buffer.from([2, 1, 1]));
        expect(events.at(-1)?.type).toBe("desk-opened");
        helper.stdout.write(Buffer.from([0, 0, 10, 20, 30, 255]));
        expect(events.at(-1)).toMatchObject({ type: "desk-cursor", id: 1, cursor: { status: "visible" } });

        const frame = deskFrame([], 1, -50, 80);
        frame[33] = 1;
        frame.set([0x34, 0x12, 0xcd, 0xab], 42);
        pads.applyDesk(frame);
        expect(deskFrames(helper).slice(-2)).toEqual([
            [12, 0x34, 0x12, 0xcd, 0xab],
            [7, 1, 1, 1, 0],
        ]);
        frame[33] = 2;
        pads.applyDesk(frame);
        expect(deskFrames(helper)).toHaveLength(4);
        pads.stop();
    });

    it("reports relative-only mode on Wayland without setting a native source", async () => {
        const { pads, helpers, events } = fixture("linux", () => "wayland");
        const status = pads.status();
        helpers[0].reply(0, 0);
        await status;
        pads.arm();
        pads.openDesk(1);
        helpers[0].reply(1, 1);
        expect(events.at(-1)).toEqual({ type: "desk-cursor", id: 1, cursor: { status: "wayland" } });
        expect(deskFrames(helpers[0])).toEqual([[5, 0, 0, 0, 0]]);
        pads.stop();
    });

    it("makes nothing until the host agreed in the app's own dialog", async () => {
        const { pads, events, helpers } = await ready();
        pads.openDesk(5);
        pads.applyDesk(deskFrame([KEY_W]));
        await settle();
        expect(deskFrames(helpers[0])).toEqual([]);
        expect(events).toEqual([{ type: "desk-failed", id: 5 }]);

        pads.arm();
        pads.openDesk(6);
        helpers[0].reply(1, 1);
        await settle();
        expect(events.at(-1)).toEqual({ type: "desk-opened", id: 6 });
        expect(deskFrames(helpers[0])).toEqual([[5, 0, 0, 0, 0]]);
        // One keyboard at a time.
        pads.openDesk(7);
        expect(events.at(-1)).toEqual({ type: "desk-failed", id: 7 });
    });

    it("presses and lets go of exactly the frame's keys and buttons, then moves", async () => {
        const { pads, helpers } = await ready();
        pads.arm();
        pads.openDesk(1);
        pads.applyDesk(deskFrame([KEY_W], 0x01, 5, -2, 120));
        pads.applyDesk(deskFrame([KEY_W], 0x01));
        pads.applyDesk(deskFrame([], 0));
        await settle();
        expect(deskFrames(helpers[0])).toEqual([
            [5, 0, 0, 0, 0],
            // W is Linux's key 17, down.
            [6, 17, 0, 1, 0],
            [7, 0x01, 1, 0, 0],
            [8, 5, 0, 0xfe, 0xff],
            [9, 120, 0, 0, 0],
            // The same keys again press nothing.
            [6, 17, 0, 0, 0],
            [7, 0x01, 0, 0, 0],
        ]);
    });

    it("sends Windows scan codes on Windows, extended keys marked", async () => {
        const { pads, helpers } = await ready("win32");
        pads.arm();
        pads.openDesk(1);
        // W, then the right arrow (E0 4D).
        pads.applyDesk(deskFrame([KEY_W, 0x4f]));
        await settle();
        expect(deskFrames(helpers[0]).slice(1)).toEqual([
            [6, 0x11, 0, 1, 0],
            [6, 0x4d, 0x01, 1, 0],
        ]);
    });

    it("never presses the host's stop key, or keys outside an ordinary keyboard", async () => {
        const { pads, helpers } = await ready();
        pads.arm();
        pads.openDesk(1);
        pads.applyDesk(deskFrame([CTRL, ALT, SHIFT, ESCAPE, 0xa5]));
        await settle();
        const pressed = deskFrames(helpers[0])
            .filter((frame) => frame[0] === 6)
            .map((frame) => frame[1]);
        // Control, Alt and Shift go down; Escape and the unknown usage do not.
        expect(pressed.sort((a, b) => a - b)).toEqual([29, 42, 56]);
        // Escape alone is fine.
        pads.applyDesk(deskFrame([ESCAPE]));
        await settle();
        expect(deskFrames(helpers[0]).at(-1)).toEqual([6, 1, 0, 1, 0]);
    });

    it("holds keys given while the helper starts, without their movement", async () => {
        const { pads, helpers } = fixture();
        pads.arm();
        pads.openDesk(1);
        pads.applyDesk(deskFrame([KEY_W], 0, 40, 40));
        helpers[0].reply(0, 0, 0);
        await settle();
        expect(deskFrames(helpers[0])).toEqual([
            [5, 0, 0, 0, 0],
            [6, 17, 0, 1, 0],
        ]);
    });

    it("presses again after the helper let go by itself, and says so", async () => {
        const { pads, events, helpers } = await ready();
        pads.arm();
        pads.openDesk(3);
        helpers[0].reply(1, 1);
        pads.applyDesk(deskFrame([KEY_W]));
        await settle();
        helpers[0].reply(4, 1);
        await settle();
        expect(events.at(-1)).toEqual({ type: "desk-rested", id: 3 });
        pads.applyDesk(deskFrame([KEY_W]));
        await settle();
        expect(deskFrames(helpers[0]).filter((frame) => frame[0] === 6)).toHaveLength(2);
    });

    it("ends the host's agreement with the keyboard and mouse, and when control is taken back", async () => {
        const { pads, events, helpers } = await ready();
        pads.arm();
        pads.openDesk(1);
        pads.closeDesk();
        expect(pads.isArmed).toBe(false);
        pads.openDesk(2);
        expect(events.at(-1)).toEqual({ type: "desk-failed", id: 2 });
        await settle();
        expect(deskFrames(helpers[0]).map((frame) => frame[0])).toEqual([5, 10]);

        pads.arm();
        pads.openDesk(4);
        pads.endControl("stop_key");
        expect(events.at(-1)).toEqual({ type: "control-ended", reason: "stop_key" });
        expect(pads.isArmed).toBe(false);
        // Nobody had control: nothing to say.
        const count = events.length;
        pads.endControl("locked");
        expect(events).toHaveLength(count);
    });

    it("renews while only the keyboard and mouse are open, and counts them lost with the helper", async () => {
        const { pads, events, helpers } = await ready();
        pads.arm();
        pads.openDesk(1);
        pads.renew();
        await settle();
        expect(helpers[0].frames.at(-1)?.[0]).toBe(4);
        helpers[0].emit("exit", 1);
        expect(events.at(-1)).toEqual({ type: "lost" });
    });

    it("stops the agreement with the page", async () => {
        const { pads } = await ready();
        pads.arm();
        pads.stop();
        expect(pads.isArmed).toBe(false);
    });
});

// The real helper against the real kernel, where this machine allows creating input devices.
const canMakeDevices = ((): boolean => {
    if (process.platform !== "linux") return false;
    try {
        accessSync("/dev/uinput", constants.W_OK);
        execFileSync("cc", ["--version"], { stdio: "ignore" });
        return true;
    } catch {
        return false;
    }
})();

describe.skipIf(!canMakeDevices)("aether-pad on this kernel", () => {
    const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native/aether-pad.c");

    it.each([
        {
            type: "xbox360",
            name: "Microsoft X-Box 360 pad",
            vendor: "045e",
            product: "028e",
            pressed: ["1 307 1", "1 316 1", "3 1 -32768", "3 5 255", "3 16 -1"],
            released: ["1 307 0", "1 316 0", "3 5 0", "3 16 0"],
        },
        {
            type: "dualshock4",
            name: "Sony Interactive Entertainment Wireless Controller",
            vendor: "054c",
            product: "09cc",
            pressed: ["1 308 1", "1 313 1", "1 316 1", "3 1 0", "3 5 255", "3 16 -1"],
            released: ["1 308 0", "1 313 0", "1 316 0", "3 1 128", "3 5 0", "3 16 0"],
        },
    ] as const)("reports $type inputs and rumble through a grabbed device", async (pad) => {
        const directory = mkdtempSync(path.join(tmpdir(), "aether-pad-"));
        const binary = path.join(directory, "aether-pad");
        const grabber = path.join(directory, "grab");
        execFileSync("cc", ["-O2", "-x", "c", "-", "-o", grabber], { input: GRABBER });
        execFileSync("cc", ["-O2", "-Wall", "-Wextra", "-Werror", source, "-o", binary]);
        const grabber = path.join(directory, "grab");
        execFileSync("cc", ["-O2", "-Wall", "-Wextra", "-Werror", "-x", "c", "-", "-o", grabber], {
            input: GRABBER,
        });
        const events: RemotePlayPadEvent[] = [];
        const pads = new RemotePlayPads(
            (event) => events.push(event),
            () => spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"] }),
        );
        try {
            expect(await pads.status()).toEqual({ available: true });
            pads.openSeat(4, 1, pad.type);
            await vi.waitFor(() => expect(events).toContainEqual({ type: "opened", seat: 4, id: 1 }));
            const node = readdirSync("/sys/class/input").find((name) => {
                try {
                    return (
                        readFileSync(`/sys/class/input/${name}/device/phys`, "utf8").trim() === "aether/remote-play/4"
                    );
                } catch {
                    return false;
                }
            });
            expect(node).toMatch(/^event\d+$/);
            const device = `/sys/class/input/${node}/device`;
            expect(readFileSync(`${device}/name`, "utf8").trim()).toBe(pad.name);
            expect(readFileSync(`${device}/id/vendor`, "utf8").trim()).toBe(pad.vendor);
            expect(readFileSync(`${device}/id/product`, "utf8").trim()).toBe(pad.product);
            const reader = startGrabber(grabber, node!, "rumble");
            try {
                await vi.waitFor(() => expect(reader.lines()).toContain("grabbed"));
                // Left face and Home pressed, left stick up, right trigger fully pressed, D-pad left.
                pads.apply(4, Uint8Array.from([0x04, 0x44, 0, 0, 0xff, 0x7f, 0, 0, 0, 0, 0, 255, 0, 0]));
                await vi.waitFor(() => expect(reader.lines()).toEqual(expect.arrayContaining([...pad.pressed])));
                await vi.waitFor(() =>
                    expect(events).toContainEqual({ type: "rumble", seat: 4, id: 1, strong: 255, weak: 64 }),
                );
                await vi.waitFor(() => expect(reader.lines()).toContain("stopped and erased"));
                // The force feedback stops, and with no renewal the helper releases the controller as well.
                await vi.waitFor(() =>
                    expect(events).toContainEqual({ type: "rumble", seat: 4, id: 1, strong: 0, weak: 0 }),
                );
                await vi.waitFor(() => expect(reader.lines()).toEqual(expect.arrayContaining([...pad.released])));
            } finally {
                pads.closeSeat(4);
                try {
                    await vi.waitFor(() => expect(existsSync(`/sys/class/input/${node}`)).toBe(false));
                } finally {
                    reader.child.kill();
                }
            }
        } finally {
            pads.stop();
        }
    });
});

/**
 * Takes an input device for itself (EVIOCGRAB) and prints its key and motion events, so a test can press keys and
 * move the pointer without any of it reaching the desktop it runs on. It can also issue force-feedback requests.
 */
const GRABBER = `
#include <fcntl.h>
#include <linux/input.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
int main(int argc, char **argv) {
    if (argc < 3) return 2;
    int fd = -1;
    for (int attempts = 0; attempts < 100; attempts++) {
        fd = open(argv[1], O_RDWR);
        if (fd >= 0 && ioctl(fd, EVIOCGRAB, 1) == 0) break;
        if (fd >= 0) close(fd);
        fd = -1;
        usleep(10000);
    }
    if (fd < 0) { printf("nograb\\n"); fflush(stdout); return 1; }
    printf("grabbed\\n");
    fflush(stdout);
    int timeout = atoi(argv[2]);
    if (argc > 3 && strcmp(argv[3], "rumble") == 0) {
        struct ff_effect effect = {
            .type = FF_RUMBLE, .id = -1, .replay = {.length = 240},
            .u.rumble = {.strong_magnitude = 65535, .weak_magnitude = 64 * 257},
        };
        if (ioctl(fd, EVIOCSFF, &effect) != 0) { perror("upload"); return 1; }
        struct input_event play = {.type = EV_FF, .code = effect.id, .value = 1};
        if (write(fd, &play, sizeof(play)) != sizeof(play)) { perror("play"); return 1; }
        usleep(110000);
        play.value = 0;
        if (write(fd, &play, sizeof(play)) != sizeof(play)) { perror("stop"); return 1; }
        if (ioctl(fd, EVIOCRMFF, effect.id) != 0) { perror("erase"); return 1; }
        printf("stopped and erased\\n");
        fflush(stdout);
    }
    struct input_event event;
    struct pollfd input = {.fd = fd, .events = POLLIN};
    while (poll(&input, 1, timeout) > 0 && read(fd, &event, sizeof(event)) == (ssize_t)sizeof(event)) {
        if (event.type == EV_KEY || event.type == EV_REL || event.type == EV_ABS) {
            printf("%d %d %d\\n", event.type, event.code, event.value);
            fflush(stdout);
        }
    }
    return 0;
}
`;

function startGrabber(grabber: string, node: string, ...args: string[]) {
    const child = spawn(grabber, [`/dev/input/${node}`, "2000", ...args], { stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    return { child, lines: () => output.split("\n").filter(Boolean) };
}

describe.skipIf(!canMakeDevices)("aether-pad keyboard and mouse on this kernel", () => {
    const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native/aether-pad.c");

    /** Whether a key code is in a /sys capabilities bitmap: hex words, most significant first. */
    function hasCapability(bitmap: string, code: number): boolean {
        const words = bitmap.trim().split(" ").reverse();
        const bits = BigInt("0x" + (words[Math.floor(code / 64)] ?? "0"));
        return ((bits >> BigInt(code % 64)) & 1n) === 1n;
    }

    it("makes a keyboard and mouse of ordinary keys only, lets go on its deadline and removes it", async () => {
        const directory = mkdtempSync(path.join(tmpdir(), "aether-desk-"));
        const binary = path.join(directory, "aether-pad");
        const grabber = path.join(directory, "grab");
        execFileSync("cc", ["-O2", "-Wall", "-Wextra", "-Werror", source, "-o", binary]);
        execFileSync("cc", ["-O2", "-x", "c", "-", "-o", grabber], { input: GRABBER });
        const events: RemotePlayPadEvent[] = [];
        const pads = new RemotePlayPads(
            (event) => events.push(event),
            () => spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"] }),
        );
        try {
            expect(await pads.status()).toEqual({ available: true });
            pads.arm();
            pads.openDesk(9);
            await vi.waitFor(() => expect(events).toContainEqual({ type: "desk-opened", id: 9 }));
            const node = readdirSync("/sys/class/input").find((name) => {
                try {
                    return (
                        readFileSync(`/sys/class/input/${name}/device/phys`, "utf8").trim() === "aether/remote-play/1"
                    );
                } catch {
                    return false;
                }
            });
            expect(node).toMatch(/^event\d+$/);
            const device = `/sys/class/input/${node}/device`;
            expect(readFileSync(`${device}/name`, "utf8").trim()).toBe("Aether remote keyboard and mouse");
            const keys = readFileSync(`${device}/capabilities/key`, "utf8");
            // Letters and mouse buttons, but no power, sleep or wake key.
            expect(hasCapability(keys, 30)).toBe(true);
            expect(hasCapability(keys, 0x110)).toBe(true);
            for (const code of [116, 142, 143]) expect(hasCapability(keys, code)).toBe(false);

            // Nothing is sent until the device is ours alone.
            const reader = startGrabber(grabber, node!);
            await vi.waitFor(() => expect(reader.lines()).toContain("grabbed"));

            // W and the left button down, moved right 3 and up 4, wheel up a notch.
            const frame = new Uint8Array(46);
            frame[0x1a >> 3] |= 1 << (0x1a & 7);
            frame[32] = 0x01;
            const view = new DataView(frame.buffer);
            view.setInt16(34, 3, true);
            view.setInt16(36, -4, true);
            view.setInt16(38, 120, true);
            pads.applyDesk(frame);
            const { lines } = reader;
            await vi.waitFor(() =>
                expect(lines()).toEqual(
                    expect.arrayContaining(["1 17 1", "1 272 1", "2 0 3", "2 1 -4", "2 11 120", "2 8 1"]),
                ),
            );
            // No renewal: the helper lets go by itself.
            await vi.waitFor(() => expect(lines()).toEqual(expect.arrayContaining(["1 17 0", "1 272 0"])), {
                timeout: 1500,
            });
            await vi.waitFor(() => expect(events).toContainEqual({ type: "desk-rested", id: 9 }));
            pads.closeDesk();
            await vi.waitFor(() => expect(existsSync(`/sys/class/input/${node}`)).toBe(false));
            reader.child.kill();
        } finally {
            pads.stop();
        }
    });
});

/**
 * The Windows helper's protocol, with its bus kept in memory: natively on Windows with clang, or elsewhere through Wine
 * when AETHER_PAD_ZIG names a zig compiler to build it with.
 */
const windowsSource = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native/aether-pad-windows.c");
const windowsHelper = ((): { build: (source: string, binary: string) => void; command: string[] } | null => {
    const flags = ["-O2", "-Wall", "-Wextra", "-Werror", "-DAETHER_PAD_FAKE_BUS"];
    try {
        if (process.platform === "win32") {
            execFileSync("clang", ["--version"], { stdio: "ignore" });
            return {
                build: (source, binary) =>
                    execFileSync("clang", [
                        ...flags,
                        "-I",
                        path.join(path.dirname(windowsSource), "vigem/include"),
                        source,
                        "-lsetupapi",
                        "-ldwmapi",
                        "-lgdi32",
                        "-o",
                        binary,
                    ]),
                command: [],
            };
        }
        const zig = process.env.AETHER_PAD_ZIG;
        if (!zig) return null;
        execFileSync("wine", ["--version"], { stdio: "ignore" });
        return {
            build: (source, binary) =>
                execFileSync(zig, [
                    "cc",
                    "-target",
                    "x86_64-windows-gnu",
                    ...flags,
                    "-I",
                    path.join(path.dirname(windowsSource), "vigem/include"),
                    source,
                    "-lsetupapi",
                    "-ldwmapi",
                    "-lgdi32",
                    "-o",
                    binary,
                ]),
            command: ["wine"],
        };
    } catch {
        return null;
    }
})();

describe.skipIf(!windowsHelper)("aether-pad for Windows", () => {
    let binary: string;

    beforeAll(() => {
        binary = path.join(mkdtempSync(path.join(tmpdir(), "aether-pad-")), "aether-pad.exe");
        windowsHelper!.build(windowsSource, binary);
    }, 120_000);

    function start(env: NodeJS.ProcessEnv = {}): () => Helper {
        const [runner, ...rest] = windowsHelper!.command;
        const environment = { ...process.env, WINEDEBUG: "-all", ...env };
        return () =>
            (runner
                ? spawn(runner, [...rest, binary], { stdio: ["pipe", "pipe", "ignore"], env: environment })
                : spawn(binary, [], {
                      stdio: ["pipe", "pipe", "ignore"],
                      env: environment,
                      windowsHide: true,
                  })) as Helper;
    }

    it("maps the wire state to the ViGEm DS4 report", async () => {
        const directory = mkdtempSync(path.join(tmpdir(), "aether-pad-ds4-"));
        const source = path.join(directory, "report.c");
        const reportBinary = path.join(directory, "report.exe");
        writeFileSync(
            source,
            `
#undef NDEBUG
#define AETHER_PAD_TEST_REPORT
#define main helper_main
#include ${JSON.stringify(windowsSource.replaceAll(path.sep, "/"))}
#undef main
#include <assert.h>

int main(void) {
    const uint8_t bytes[14] = {0x99, 0x5d, 0x00, 0x80, 0xff, 0x7f, 0xff, 0x7f, 0x00, 0x80, 231, 25};
    struct pad_state state;
    assert(parse_state(bytes, &state) == 0);
    DS4_REPORT mapped = ds4_report(&state);
    assert(mapped.wButtons == (DS4_BUTTON_CROSS | DS4_BUTTON_SQUARE | DS4_BUTTON_OPTIONS |
        DS4_BUTTON_DPAD_NORTHEAST | DS4_BUTTON_SHOULDER_LEFT | DS4_BUTTON_THUMB_RIGHT | DS4_BUTTON_TRIGGER_LEFT));
    assert(mapped.bSpecial == (DS4_SPECIAL_BUTTON_PS | DS4_SPECIAL_BUTTON_TOUCHPAD));
    assert(mapped.bThumbLX == 0 && mapped.bThumbLY == 0 && mapped.bThumbRX == 255 && mapped.bThumbRY == 255);
    assert(mapped.bTriggerL == 231 && mapped.bTriggerR == 25);
    struct pad_state opposing = {.buttons = 0x000f};
    DS4_REPORT centred = ds4_report(&opposing);
    assert(centred.wButtons == DS4_BUTTON_DPAD_NONE && centred.bThumbLY == 128);
    return 0;
}
        `,
        );
        windowsHelper!.build(source, reportBinary);
        const [runner, ...args] = windowsHelper!.command;
        expect(() =>
            execFileSync(runner ?? reportBinary, runner ? [...args, reportBinary] : [], {
                env: { ...process.env, WINEDEBUG: "-all" },
                timeout: 20_000,
            }),
        ).not.toThrow();
    }, 60_000);

    it.each(["xbox360", "dualshock4"])(
        "makes a %s controller and releases it on its deadline",
        async (type) => {
            const events: RemotePlayPadEvent[] = [];
            const pads = new RemotePlayPads((event) => events.push(event), start(), "win32");
            try {
                expect(await waitForStatus(pads)).toEqual({ available: true });
                pads.openSeat(3, 7, type);
                await vi.waitFor(() => expect(events).toContainEqual({ type: "opened", seat: 3, id: 7 }), {
                    timeout: 5000,
                });
                // A pressed, then no renewal: the helper lets go by itself.
                pads.apply(3, Uint8Array.from([0x00, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
                await vi.waitFor(() => expect(events).toContainEqual({ type: "rested", seat: 3, id: 7 }), {
                    timeout: 3000,
                });
                pads.closeSeat(3);
            } finally {
                pads.stop();
            }
        },
        60_000,
    );

    it("takes keyboard and mouse frames, lets go on its deadline and closes them", async () => {
        const events: RemotePlayPadEvent[] = [];
        const pads = new RemotePlayPads((event) => events.push(event), start(), "win32");
        try {
            expect(await waitForStatus(pads)).toEqual({ available: true });
            pads.arm();
            pads.openDesk(11);
            await vi.waitFor(() => expect(events).toContainEqual({ type: "desk-opened", id: 11 }), { timeout: 5000 });
            // W held, then no renewal: the helper lets go by itself and says so.
            const frame = new Uint8Array(46);
            frame[0x1a >> 3] |= 1 << (0x1a & 7);
            pads.applyDesk(frame);
            await vi.waitFor(() => expect(events).toContainEqual({ type: "desk-rested", id: 11 }), {
                timeout: 3000,
            });
            pads.closeDesk();
        } finally {
            pads.stop();
        }
    }, 60_000);

    it("says the driver is missing", async () => {
        const pads = new RemotePlayPads(() => {}, start({ AETHER_PAD_FAKE_BUS: "missing" }), "win32");
        expect(await waitForStatus(pads)).toEqual({ available: false, problem: "missing_driver" });
        pads.stop();
    }, 60_000);

    /** Wine may take longer than the helper's ready timeout to start the first time: ask until it has started once. */
    async function waitForStatus(pads: RemotePlayPads): Promise<unknown> {
        for (let attempt = 0; ; attempt++) {
            const status = await pads.status();
            if (!("problem" in status) || status.problem !== "helper_failed" || attempt >= 5) return status;
        }
    }
});
