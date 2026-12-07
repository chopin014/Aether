/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { spawn, type ChildProcessByStdio } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { app, ipcMain, type WebContents } from "electron";
import type {
    RemotePlayDriverInstallResult,
    RemotePlayPadEvent,
    RemotePlayPadProblem,
    RemotePlayPadStatus,
} from "shared-types";

import { installDriverOnce } from "./remote-play-driver.js";

/** The helper's request frame: operation, seat, 14 bytes of controller state. */
const FRAME_BYTES = 16;
const STATE_BYTES = 14;
const REPLY_BYTES = 4;
const FIRST_SEAT = 2;
const LAST_SEAT = 4;
/** How long the helper may take to say whether it can make controllers. */
const READY_TIMEOUT_MS = 3000;

const enum Op {
    Open = 1,
    State = 2,
    Close = 3,
    Renew = 4,
}

const enum Reply {
    Ready = 0,
    Opened = 1,
    Failed = 2,
    Closed = 3,
    /** The helper put a seat's controller at rest by itself, as nothing renewed it. */
    Rested = 4,
}

const EACCES = 13;
const EPERM = 1;
/** On Windows: the virtual controller driver is not installed. */
const ENOENT = 2;

export type Helper = ChildProcessByStdio<Writable, Readable, null>;

/** Where the controller helper is: in the app's resources once packaged, next to the build output otherwise. */
export function helperPath(resourcesPath: string | undefined, platform: NodeJS.Platform = process.platform): string {
    const name = platform === "win32" ? "aether-pad.exe" : "aether-pad";
    if (resourcesPath) return path.join(resourcesPath, "native", "remote-play", name);
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "native-pad", name);
}

const isSeat = (seat: unknown): seat is number =>
    typeof seat === "number" && Number.isInteger(seat) && seat >= FIRST_SEAT && seat <= LAST_SEAT;
const isOpenId = (id: unknown): id is number => typeof id === "number" && Number.isSafeInteger(id) && id >= 0;

/** One open of a seat, with the renderer's name for it. Each is its own object, even if a reloaded page reuses ids. */
interface Reservation {
    readonly id: number;
    /** Whether its Open frame went to the helper. Until then, states wait here: the helper would drop them. */
    sent: boolean;
    /** The latest state given before the Open frame went. */
    pending?: Uint8Array;
}

/**
 * The host's virtual controllers, made by a small helper program that this class starts on demand and stops with
 * the renderer that uses it. The helper releases every controller on its own when renewals stop, and removes them all
 * when its input closes, so neither a stalled renderer nor a crashed app leaves a button held.
 */
export class RemotePlayPads {
    private helper?: Helper;
    private ready?: Promise<RemotePlayPadStatus>;
    /** Whether the running helper said it can make controllers. */
    private available = false;
    /** Seats opened or being opened, each with the reservation that opened it. */
    private readonly open = new Map<number, Reservation>();
    /**
     * Opens sent to the running helper and not yet answered, oldest first, per seat. The helper answers in order, so
     * each answer belongs to the oldest: an answer for a seat closed and opened again since must not touch the new one.
     */
    private awaiting = new Map<number, Reservation[]>();

    public constructor(
        private readonly emit: (event: RemotePlayPadEvent) => void,
        private readonly start: () => Helper,
        private readonly platform: NodeJS.Platform = process.platform,
    ) {}

    /** Whether controllers can be made here, starting the helper to find out. */
    public status(): Promise<RemotePlayPadStatus> {
        if (this.platform !== "linux" && this.platform !== "win32") {
            return Promise.resolve({ available: false, problem: "unsupported_os" });
        }
        this.ready ??= this.launch();
        return this.ready;
    }

    private launch(): Promise<RemotePlayPadStatus> {
        return new Promise((resolve) => {
            // Everything here belongs to this one helper process: a helper replaced meanwhile (it crashed, or the
            // page reloaded) must not answer for, or stop, the one after it.
            let helper: Helper | undefined;
            let settled = false;
            const settle = (status: RemotePlayPadStatus): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (helper && this.helper !== helper) {
                    resolve({ available: false, problem: "helper_failed" });
                    return;
                }
                this.available = status.available;
                // A helper that could not start is tried again next time: the user may have fixed the problem.
                if (!status.available) this.ready = undefined;
                resolve(status);
            };
            const timer = setTimeout(() => {
                settle({ available: false, problem: "helper_failed" });
                if (!helper) return;
                if (this.helper === helper) {
                    // Keep the seats' reservations: each seat waiting on this helper reports its own failure.
                    this.helper = undefined;
                    this.ready = undefined;
                    this.available = false;
                    this.awaiting = new Map();
                }
                RemotePlayPads.terminate(helper);
            }, READY_TIMEOUT_MS);
            try {
                helper = this.start();
            } catch {
                settle({ available: false, problem: "helper_failed" });
                return;
            }
            const started = helper;
            this.helper = started;
            started.on("error", () => {
                settle({ available: false, problem: "helper_failed" });
                this.lost(started);
            });
            started.on("exit", () => {
                settle({ available: false, problem: "helper_failed" });
                this.lost(started);
            });
            started.stdin.on("error", () => this.lost(started));
            let replies = Buffer.alloc(0);
            started.stdout.on("data", (chunk: Buffer) => {
                replies = Buffer.concat([replies, chunk]);
                while (replies.byteLength >= REPLY_BYTES) {
                    const [kind, seat] = replies;
                    const code = replies.readUInt16LE(2);
                    replies = replies.subarray(REPLY_BYTES);
                    if (kind === Reply.Ready) {
                        settle(code === 0 ? { available: true } : { available: false, problem: this.problemOf(code) });
                    } else if (this.helper !== started) {
                        // A replaced helper's controllers are gone; what it says about them no longer matters.
                    } else if (kind === Reply.Opened || kind === Reply.Failed) {
                        const reservation = this.awaiting.get(seat)?.shift();
                        if (!reservation || this.open.get(seat) !== reservation) continue;
                        if (kind === Reply.Failed) this.open.delete(seat);
                        this.emit({ type: kind === Reply.Opened ? "opened" : "failed", seat, id: reservation.id });
                    } else if (kind === Reply.Rested) {
                        // Replies come in order: while an open of the seat is still unanswered, the rest was of a
                        // controller closed since.
                        const reservation = this.open.get(seat);
                        if (reservation && !this.awaiting.get(seat)?.length) {
                            this.emit({ type: "rested", seat, id: reservation.id });
                        }
                    }
                }
            });
        });
    }

    private problemOf(code: number): RemotePlayPadProblem {
        if (code === EACCES || code === EPERM) return "no_permission";
        if (code === ENOENT && this.platform === "win32") return "missing_driver";
        return "helper_failed";
    }

    /** The helper went away: its controllers went with it. */
    private lost(helper: Helper): void {
        if (this.helper !== helper) return;
        this.helper = undefined;
        this.ready = undefined;
        this.available = false;
        this.awaiting = new Map();
        if (this.open.size > 0) {
            this.open.clear();
            this.emit({ type: "lost" });
        }
    }

    private send(op: Op, seat: number, state?: Uint8Array): boolean {
        const helper = this.helper;
        if (!helper || helper.stdin.destroyed) return false;
        const frame = Buffer.alloc(FRAME_BYTES);
        frame[0] = op;
        frame[1] = seat;
        if (state) frame.set(state, 2);
        helper.stdin.write(frame);
        return true;
    }

    private sendOpen(seat: number, reservation: Reservation): void {
        if (!this.send(Op.Open, seat)) return;
        reservation.sent = true;
        const queue = this.awaiting.get(seat) ?? [];
        queue.push(reservation);
        this.awaiting.set(seat, queue);
        // The renderer sends a state once: one given while the helper started must still reach the controller.
        const pending = reservation.pending;
        reservation.pending = undefined;
        if (pending) this.send(Op.State, seat, pending);
    }

    public openSeat(seat: unknown, id: unknown): void {
        if (!isSeat(seat) || !isOpenId(id) || this.open.has(seat)) return;
        const reservation: Reservation = { id, sent: false };
        this.open.set(seat, reservation);
        // Usually the host checked the status before seating anyone: open at once, so the first state follows it.
        if (this.available) {
            this.sendOpen(seat, reservation);
            return;
        }
        void this.status().then((status) => {
            // The seat may have closed while the helper started, and been opened again with another helper.
            if (this.open.get(seat) !== reservation) return;
            if (!status.available) {
                this.open.delete(seat);
                this.emit({ type: "failed", seat, id });
                return;
            }
            this.sendOpen(seat, reservation);
        });
    }

    public apply(seat: unknown, state: unknown): void {
        if (!isSeat(seat) || !(state instanceof Uint8Array) || state.byteLength !== STATE_BYTES) return;
        const reservation = this.open.get(seat);
        if (!reservation) return;
        if (reservation.sent) this.send(Op.State, seat, state);
        else reservation.pending = state;
    }

    public closeSeat(seat: unknown): void {
        if (!isSeat(seat) || !this.open.delete(seat)) return;
        this.send(Op.Close, seat);
    }

    public renew(): void {
        if (this.open.size > 0) this.send(Op.Renew, 0);
    }

    /** Stops the helper, which removes every controller. */
    public stop = (): void => {
        const helper = this.helper;
        this.reset();
        if (helper) RemotePlayPads.terminate(helper);
    };

    private reset(): void {
        this.awaiting = new Map();
        this.helper = undefined;
        this.ready = undefined;
        this.available = false;
        this.open.clear();
    }

    private static terminate(helper: Helper): void {
        helper.stdin.end();
        // Closing its input is enough; make sure a stuck helper goes too.
        setTimeout(() => {
            if (helper.exitCode === null && helper.signalCode === null) helper.kill("SIGKILL");
        }, 1000).unref();
    }
}

/** Install the controller IPC, restricted to the app's top-level renderer, and tie the helper's life to it. */
export function setupRemotePlayPads(
    owner: WebContents,
    start?: () => Helper,
    installDriver: () => Promise<RemotePlayDriverInstallResult> = installDriverOnce,
    platform: NodeJS.Platform = process.platform,
): RemotePlayPads {
    const pads = new RemotePlayPads(
        (event) => {
            if (!owner.isDestroyed()) owner.send("aether:remote-play-event", event);
        },
        start ??
            ((): Helper =>
                spawn(helperPath(app.isPackaged ? process.resourcesPath : undefined), [], {
                    stdio: ["pipe", "pipe", "ignore"],
                    windowsHide: true,
                })),
        platform,
    );
    const fromOwner = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
        event.sender === owner && event.senderFrame === owner.mainFrame;
    ipcMain.removeHandler("aether:remote-play-status");
    ipcMain.handle("aether:remote-play-status", (event) => {
        if (!fromOwner(event)) throw new Error("Invalid remote play sender");
        return pads.status();
    });
    ipcMain.removeHandler("aether:remote-play-install-driver");
    ipcMain.handle("aether:remote-play-install-driver", (event): Promise<RemotePlayDriverInstallResult> => {
        if (!fromOwner(event)) throw new Error("Invalid remote play sender");
        // Only Windows needs a driver; the renderer names nothing to download or run.
        return platform === "win32" ? installDriver() : Promise.resolve("failed");
    });
    ipcMain.removeAllListeners("aether:remote-play-pad");
    ipcMain.on("aether:remote-play-pad", (event, op: unknown, seat: unknown, extra: unknown) => {
        if (!fromOwner(event)) return;
        if (op === "open") pads.openSeat(seat, extra);
        else if (op === "apply") pads.apply(seat, extra);
        else if (op === "close") pads.closeSeat(seat);
        else if (op === "renew") pads.renew();
    });
    // Controllers belong to the page that opened them.
    owner.on("destroyed", pads.stop);
    owner.on("render-process-gone", pads.stop);
    owner.on("did-start-loading", pads.stop);
    app.on("will-quit", pads.stop);
    return pads;
}
