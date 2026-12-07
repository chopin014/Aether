/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { execFileSync, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
    accessSync,
    constants,
    existsSync,
    mkdtempSync,
    openSync,
    closeSync,
    readdirSync,
    readFileSync,
    readSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import type { RemotePlayPadEvent } from "shared-types";

import { helperPath, RemotePlayPads, setupRemotePlayPads, type Helper } from "./remote-play-pads.js";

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
}));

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

function fixture(platform: NodeJS.Platform = "linux") {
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
    );
    return { pads, events, helpers };
}

const STATE = Uint8Array.from([0x00, 0x10, 1, 0, 2, 0, 3, 0, 4, 0, 5, 6, 0, 0]);

describe("RemotePlayPads", () => {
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
        pad({ sender: owner, senderFrame: owner.mainFrame }, "open", 3, 2);
        await settle();
        expect(helpers[0].frames.map((frame) => frame.slice(0, 2))).toEqual([[1, 3]]);

        helpers[0].reply(1, 3);
        await settle();
        expect(owner.send).toHaveBeenCalledWith("aether:remote-play-event", { type: "opened", seat: 3, id: 2 });

        owner.emit("render-process-gone");
        await settle();
        expect(helpers[0].stdin.writableEnded).toBe(true);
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

    /** Reads key and axis events from an input device until `count` arrive or the time runs out. */
    function readEvents(fd: number, count: number, timeoutMs: number): [number, number, number][] {
        const events: [number, number, number][] = [];
        const buffer = Buffer.alloc(24 * 64);
        const until = Date.now() + timeoutMs;
        while (events.length < count && Date.now() < until) {
            let read = 0;
            try {
                read = readSync(fd, buffer);
            } catch {
                // Nothing to read yet (non-blocking).
            }
            for (let i = 0; i + 24 <= read; i += 24) {
                const type = buffer.readUInt16LE(i + 16);
                if (type === 1 || type === 3) {
                    events.push([type, buffer.readUInt16LE(i + 18), buffer.readInt32LE(i + 20)]);
                }
            }
            if (read === 0) execFileSync("sleep", ["0.01"]);
        }
        return events;
    }

    it("makes an Xbox controller that games can read, releases it on its deadline and removes it", async () => {
        const directory = mkdtempSync(path.join(tmpdir(), "aether-pad-"));
        const binary = path.join(directory, "aether-pad");
        execFileSync("cc", ["-O2", "-Wall", "-Wextra", "-Werror", source, "-o", binary]);
        const events: RemotePlayPadEvent[] = [];
        const pads = new RemotePlayPads(
            (event) => events.push(event),
            () => spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"] }),
        );
        try {
            expect(await pads.status()).toEqual({ available: true });
            pads.openSeat(4, 1);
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
            expect(readFileSync(`/sys/class/input/${node}/device/name`, "utf8").trim()).toBe("Microsoft X-Box 360 pad");
            expect(readFileSync(`/sys/class/input/${node}/device/id/vendor`, "utf8").trim()).toBe("045e");
            // udev gives the new node its group a moment after the kernel makes it.
            const fd = await vi.waitFor(
                () => openSync(`/dev/input/${node}`, constants.O_RDONLY | constants.O_NONBLOCK),
                {
                    timeout: 2000,
                },
            );
            try {
                // A pressed, left stick fully up, right trigger fully pressed.
                pads.apply(4, Uint8Array.from([0x00, 0x10, 0, 0, 0xff, 0x7f, 0, 0, 0, 0, 0, 255, 0, 0]));
                const pressed = readEvents(fd, 3, 1000);
                expect(pressed).toContainEqual([1, 0x130, 1]);
                expect(pressed).toContainEqual([3, 0x01, -32768]);
                expect(pressed).toContainEqual([3, 0x05, 255]);
                // No renewal: the helper lets go by itself.
                const released = readEvents(fd, 3, 1500);
                expect(released).toContainEqual([1, 0x130, 0]);
                expect(released).toContainEqual([3, 0x05, 0]);
            } finally {
                closeSync(fd);
            }
            pads.closeSeat(4);
            await vi.waitFor(() => expect(existsSync(`/sys/class/input/${node}`)).toBe(false));
        } finally {
            pads.stop();
        }
    });
});

/**
 * The Windows helper's protocol, with its bus kept in memory: natively on Windows with clang, or elsewhere through Wine
 * when AETHER_PAD_ZIG names a zig compiler to build it with.
 */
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
                        path.join(path.dirname(source), "vigem/include"),
                        source,
                        "-lsetupapi",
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
                    path.join(path.dirname(source), "vigem/include"),
                    source,
                    "-lsetupapi",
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
    const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native/aether-pad-windows.c");
    let binary: string;

    beforeAll(() => {
        binary = path.join(mkdtempSync(path.join(tmpdir(), "aether-pad-")), "aether-pad.exe");
        windowsHelper!.build(source, binary);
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

    it("makes controllers, puts them at rest on its deadline and closes them", async () => {
        const events: RemotePlayPadEvent[] = [];
        const pads = new RemotePlayPads((event) => events.push(event), start(), "win32");
        try {
            expect(await waitForStatus(pads)).toEqual({ available: true });
            pads.openSeat(3, 7);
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
