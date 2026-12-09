import { createHash } from "node:crypto";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable, Writable } from "node:stream";
import { app, ipcMain, nativeImage, powerMonitor, screen, type WebContents } from "electron";
import type {
    RemotePlayControlEndReason,
    RemotePlayCursor,
    RemotePlayDriverInstallResult,
    RemotePlayPadEvent,
    RemotePlayPadProblem,
    RemotePlayPadStatus,
    RemotePlayPadType,
} from "shared-types";

import { installDriverOnce } from "./remote-play-driver.js";
import { hostKeyCode, makesStopKey } from "./remote-play-keys.js";
import {
    confirmInDialog,
    nativeStopKey,
    portalStopKey,
    RemotePlayControlGate,
    systemNotify,
    type ControlDeps,
} from "./remote-play-control.js";
import { setRemoteControlStop } from "./tray.js";
import { getBuildConfig } from "./build-config.js";
import { selectedDisplayMediaSource } from "./displayMediaCallback.js";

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
    DeskOpen = 5,
    /** A key, by the host's own code (u16 at 2), down or up (byte 4). */
    DeskKey = 6,
    /** A mouse button bit (byte 2), down or up (byte 3). */
    DeskButton = 7,
    /** Pointer movement: two i16 at 2 and 4. */
    DeskMove = 8,
    /** Wheel turning in 120ths of a notch: vertical and horizontal i16 at 2 and 4. */
    DeskWheel = 9,
    DeskClose = 10,
    DeskSource = 11,
    DeskAbsolute = 12,
}

/** The helper's seat number for the keyboard and mouse; controllers are 2 to 4. */
const DESK_SEAT = 1;
const DESK_FRAME_BYTES = 46;
const MAX_CURSOR_BYTES = 5 + 64 * 64 * 4;
const DESK_BUTTONS = [0x01, 0x02, 0x04, 0x08, 0x10];

const enum Reply {
    Ready = 0,
    Opened = 1,
    Failed = 2,
    Closed = 3,
    /** The helper put a seat's controller at rest by itself, as nothing renewed it. */
    Rested = 4,
    /** Current strong and weak motor magnitudes, one byte each in that order. */
    Rumble = 5,
    /** The host's pointer: whether it shows, and its picture when it changes. */
    Cursor = 6,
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
    readonly padType: RemotePlayPadType;
    /** Whether its Open frame went to the helper. Until then, states wait here: the helper would drop them. */
    sent: boolean;
    /** The latest state given before the Open frame went. */
    pending?: Uint8Array;
}

/** The guest's keyboard and mouse on this computer, while open. */
interface Desk {
    readonly id: number;
    /** Whether its Open frame went to the helper. */
    sent: boolean;
    /** Keys held, by HID usage. */
    readonly held: Set<number>;
    source?: typeof selectedDisplayMediaSource;
    absoluteAvailable: boolean;
    buttons: number;
    /** The latest frame given before the Open frame went, without its movement. */
    pending?: Uint8Array;
}

/** Encodes the selected native window, XRandR monitor, or a physical point within the Windows monitor. */
export function encodePointerSource(
    source: NonNullable<typeof selectedDisplayMediaSource>,
    platform: NodeJS.Platform,
    screenApi: Pick<typeof screen, "getAllDisplays" | "dipToScreenPoint">,
): Uint8Array | null {
    const match = /^(screen|window):(-?\d{1,20}):[01]$/.exec(source.id);
    if (!match) return null;
    const [, type, id] = match;
    const payload = Buffer.alloc(14);
    if (type === "screen" && platform === "win32") {
        const display = screenApi.getAllDisplays().find((d) => String(d.id) === source.display_id);
        if (!display) return null;
        const { x, y, width, height } = display.bounds;
        const point = screenApi.dipToScreenPoint({ x: x + Math.floor(width / 2), y: y + Math.floor(height / 2) });
        payload[0] = 3;
        payload.writeInt32LE(point.x, 1);
        payload.writeInt32LE(point.y, 5);
    } else {
        const handle = BigInt(id);
        if (handle < -1n || handle > 0xffffffffffffffffn || (type === "window" && handle <= 0n)) return null;
        payload[0] = type === "window" ? 1 : 2;
        payload.writeBigUInt64LE(BigInt.asUintN(64, handle), 1);
    }
    return payload;
}

/** Parses a helper cursor reply containing a status and optional premultiplied BGRA pixels. */
export function parsePointerCursor(payload: Buffer): RemotePlayCursor | null {
    if (payload.length === 1 && payload[0] === 0) return { status: "unavailable" };
    if (payload.length === 1 && payload[0] === 1) return { status: "hidden" };
    if (payload.length === 1 && payload[0] === 2) return { status: "visible" };
    const [status, width, height, x, y] = payload;
    if (status !== 2 || !width || width > 64 || !height || height > 64 || x >= width || y >= height) return null;
    if (payload.length !== 5 + 4 * width * height) return null;
    const png = nativeImage.createFromBitmap(payload.subarray(5), { width, height }).toPNG();
    if (!png.length) return { status: "visible" };
    return {
        status: "visible",
        shape: { hash: createHash("sha256").update(payload).digest("hex"), x, y, png: png.toString("base64") },
    };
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
    /**
     * Whether the host agreed, in the app's own dialog, to give someone the keyboard and mouse. Nothing the page
     * asks makes them otherwise; the agreement lasts until they are closed.
     */
    private armed = false;
    private desk: Desk | null = null;
    /** Keyboard and mouse opens sent to the running helper and not yet answered, oldest first. */
    private deskAwaiting: Desk[] = [];

    public constructor(
        private readonly emit: (event: RemotePlayPadEvent) => void,
        private readonly start: () => Helper,
        private readonly platform: NodeJS.Platform = process.platform,
        private readonly pointerSource?: () => typeof selectedDisplayMediaSource | "wayland",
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
                    if (kind === Reply.Cursor) {
                        if (code > MAX_CURSOR_BYTES) {
                            this.lost(started);
                            RemotePlayPads.terminate(started);
                            return;
                        }
                        if (replies.length < REPLY_BYTES + code) break;
                        if (
                            this.helper === started &&
                            seat === DESK_SEAT &&
                            this.desk?.source &&
                            !this.deskAwaiting.length
                        ) {
                            const cursor = parsePointerCursor(replies.subarray(REPLY_BYTES, REPLY_BYTES + code));
                            if (cursor) {
                                this.desk.absoluteAvailable = cursor.status === "visible" || cursor.status === "hidden";
                                this.emit({ type: "desk-cursor", id: this.desk.id, cursor });
                            }
                        }
                        replies = replies.subarray(REPLY_BYTES + code);
                        continue;
                    }
                    replies = replies.subarray(REPLY_BYTES);
                    if (kind === Reply.Ready) {
                        settle(code === 0 ? { available: true } : { available: false, problem: this.problemOf(code) });
                    } else if (this.helper !== started) {
                        // A replaced helper's controllers are gone; what it says about them no longer matters.
                    } else if (seat === DESK_SEAT) {
                        this.deskReply(kind);
                    } else if (kind === Reply.Opened || kind === Reply.Failed) {
                        const reservation = this.awaiting.get(seat)?.shift();
                        if (!reservation || this.open.get(seat) !== reservation) continue;
                        if (kind === Reply.Failed) this.open.delete(seat);
                        this.emit({ type: kind === Reply.Opened ? "opened" : "failed", seat, id: reservation.id });
                    } else if (kind === Reply.Rested || kind === Reply.Rumble) {
                        // Replies come in order: while the current open is unanswered this is from an old controller.
                        const reservation = this.open.get(seat);
                        if (reservation && !this.awaiting.get(seat)?.length) {
                            const id = reservation.id;
                            this.emit(
                                kind === Reply.Rested
                                    ? { type: "rested", seat, id }
                                    : { type: "rumble", seat, id, strong: code & 0xff, weak: code >> 8 },
                            );
                        }
                    }
                }
            });
        });
    }

    private deskReply(kind: number): void {
        if (kind === Reply.Opened || kind === Reply.Failed) {
            const desk = this.deskAwaiting.shift();
            if (!desk || this.desk !== desk) return;
            if (kind === Reply.Failed) this.desk = null;
            this.emit({ type: kind === Reply.Opened ? "desk-opened" : "desk-failed", id: desk.id });
            if (kind === Reply.Opened && this.pointerSource) {
                const source = this.pointerSource();
                const payload =
                    source && source !== "wayland" ? encodePointerSource(source, this.platform, screen) : null;
                if (payload && source && source !== "wayland") {
                    desk.source = source;
                    this.send(Op.DeskSource, DESK_SEAT, payload);
                } else {
                    this.emit({
                        type: "desk-cursor",
                        id: desk.id,
                        cursor: { status: source === "wayland" ? "wayland" : "unavailable" },
                    });
                }
            }
        } else if (kind === Reply.Rested && this.desk && !this.deskAwaiting.length) {
            // The helper let go of everything: the next frame must press again whatever is held then.
            this.desk.held.clear();
            this.desk.buttons = 0;
            this.emit({ type: "desk-rested", id: this.desk.id });
        }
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
        this.deskAwaiting = [];
        if (this.open.size > 0 || this.desk) {
            this.open.clear();
            this.desk = null;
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

    /** Sends a keyboard and mouse frame with two 16-bit values. */
    private sendDesk(op: Op, first: number, second = 0, signed = false, absolute = false): void {
        const payload = Buffer.alloc(5);
        if (signed) {
            payload.writeInt16LE(first, 0);
            payload.writeInt16LE(second, 2);
        } else {
            payload.writeUInt16LE(first, 0);
            payload.writeUInt16LE(second, 2);
        }
        if (absolute) payload[4] = 1;
        this.send(op, DESK_SEAT, payload);
    }

    private sendOpen(seat: number, reservation: Reservation): void {
        if (!this.send(Op.Open, seat, Uint8Array.of(reservation.padType === "dualshock4" ? 1 : 0))) return;
        reservation.sent = true;
        const queue = this.awaiting.get(seat) ?? [];
        queue.push(reservation);
        this.awaiting.set(seat, queue);
        // The renderer sends a state once: one given while the helper started must still reach the controller.
        const pending = reservation.pending;
        reservation.pending = undefined;
        if (pending) this.send(Op.State, seat, pending);
    }

    public openSeat(seat: unknown, id: unknown, padType: unknown = "xbox360"): void {
        if (!isSeat(seat) || !isOpenId(id) || this.open.has(seat)) return;
        if (padType !== "xbox360" && padType !== "dualshock4") return;
        const reservation: Reservation = { id, padType, sent: false };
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
        if (this.open.size > 0 || this.desk) this.send(Op.Renew, 0);
    }

    /** The host agreed in the app's own dialog: the page may now make the keyboard and mouse. */
    public arm(): void {
        this.armed = true;
    }

    public get isArmed(): boolean {
        return this.armed;
    }

    public openDesk(id: unknown): void {
        if (!isOpenId(id)) return;
        if (!this.armed || this.desk) {
            // Nobody agreed here, or they are open already: the page gets no second keyboard.
            this.emit({ type: "desk-failed", id });
            return;
        }
        const desk: Desk = { id, sent: false, held: new Set(), buttons: 0, absoluteAvailable: false };
        this.desk = desk;
        if (this.available) {
            this.sendDeskOpen(desk);
            return;
        }
        void this.status().then((status) => {
            if (this.desk !== desk) return;
            if (!status.available) {
                this.desk = null;
                this.emit({ type: "desk-failed", id });
                return;
            }
            this.sendDeskOpen(desk);
        });
    }

    private sendDeskOpen(desk: Desk): void {
        if (!this.send(Op.DeskOpen, DESK_SEAT)) return;
        desk.sent = true;
        this.deskAwaiting.push(desk);
        const pending = desk.pending;
        desk.pending = undefined;
        if (pending) this.applyDesk(pending);
    }

    /**
     * Applies a frame from the page. Position the absolute pointer before processing clicks. Keys outside
     * the allowed set, and the host's own stop key, are never pressed.
     */
    public applyDesk(frame: unknown): void {
        const desk = this.desk;
        if (!this.armed || !desk || !(frame instanceof Uint8Array) || frame.byteLength !== DESK_FRAME_BYTES) return;
        if (frame[33] > 1) return;
        if (!desk.sent) {
            // Held keys and buttons still count once it opens; movement from before does not.
            const held = frame.slice();
            held.fill(0, 33);
            desk.pending = held;
            return;
        }
        const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        const wanted = new Set<number>();
        for (let usage = 0; usage < 256; usage++) {
            if (frame[usage >> 3] & (1 << (usage & 7))) wanted.add(usage);
        }
        // Letting go first, so a key moving between two held ones is never held twice over.
        // Deleting the key being visited is safe while going through a set.
        for (const usage of desk.held) {
            if (wanted.has(usage)) continue;
            desk.held.delete(usage);
            this.sendDesk(Op.DeskKey, hostKeyCode(usage, this.platform)!, 0);
        }
        for (const usage of wanted) {
            if (desk.held.has(usage)) continue;
            const code = hostKeyCode(usage, this.platform);
            if (code === undefined || makesStopKey(wanted, usage)) continue;
            desk.held.add(usage);
            this.sendDesk(Op.DeskKey, code, 1);
        }
        if (desk.source && desk.source !== this.pointerSource?.()) {
            desk.absoluteAvailable = false;
            desk.source = undefined;
            this.send(Op.DeskSource, DESK_SEAT, new Uint8Array(1));
            this.emit({ type: "desk-cursor", id: desk.id, cursor: { status: "unavailable" } });
        }
        const absolute = frame[33] === 1;
        if (absolute && desk.absoluteAvailable) {
            this.sendDesk(Op.DeskAbsolute, view.getUint16(42, true), view.getUint16(44, true));
        }
        // A position for a vanished source must not turn into a click at the host's current pointer.
        const allowMouse = !absolute || desk.absoluteAvailable;
        const buttons = view.getUint8(32) & (allowMouse ? 0x1f : desk.buttons);
        for (const bit of DESK_BUTTONS) {
            if ((buttons & bit) === (desk.buttons & bit)) continue;
            this.send(Op.DeskButton, DESK_SEAT, Uint8Array.of(bit, buttons & bit ? 1 : 0, absolute ? 1 : 0));
        }
        desk.buttons = buttons & DESK_BUTTONS.reduce((mask, bit) => mask | bit, 0);
        const dx = view.getInt16(34, true);
        const dy = view.getInt16(36, true);
        if (!absolute && (dx || dy)) this.sendDesk(Op.DeskMove, dx, dy, true);
        const wheel = view.getInt16(38, true);
        const hwheel = view.getInt16(40, true);
        if (allowMouse && (wheel || hwheel)) this.sendDesk(Op.DeskWheel, wheel, hwheel, true, absolute);
    }

    /** Lets go of everything and removes the keyboard and mouse; the host's agreement ends with them. */
    public closeDesk = (): void => {
        this.armed = false;
        const desk = this.desk;
        this.desk = null;
        if (desk?.sent) this.send(Op.DeskClose, DESK_SEAT);
    };

    /** The host took back control outside the page: close at once, then tell the page. */
    public endControl(reason: RemotePlayControlEndReason): void {
        if (!this.armed && !this.desk) return;
        this.closeDesk();
        this.emit({ type: "control-ended", reason });
    }

    /** Stops the helper, which removes every controller. */
    public stop = (): void => {
        const helper = this.helper;
        this.reset();
        if (helper) RemotePlayPads.terminate(helper);
    };

    private reset(): void {
        this.armed = false;
        this.desk = null;
        this.deskAwaiting = [];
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

function usesWayland(platform: NodeJS.Platform): boolean {
    return platform === "linux" && (process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY);
}

/** The stop key for this desktop: the shortcut portal under Wayland, Electron's own shortcuts elsewhere. */
function stopKeyFor(platform: NodeJS.Platform): ControlDeps["stopKey"] {
    if (usesWayland(platform)) {
        return portalStopKey(getBuildConfig().desktopName.replace(/\.desktop$/, ""));
    }
    return platform === "win32" || platform === "linux" ? nativeStopKey() : null;
}

/** Install the controller IPC, restricted to the app's top-level renderer, and tie the helper's life to it. */
export function setupRemotePlayPads(
    owner: WebContents,
    start?: () => Helper,
    installDriver: () => Promise<RemotePlayDriverInstallResult> = installDriverOnce,
    platform: NodeJS.Platform = process.platform,
    controlDeps?: ControlDeps,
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
        () => (usesWayland(platform) ? "wayland" : selectedDisplayMediaSource),
    );
    const fromOwner = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean =>
        event.sender === owner && event.senderFrame === owner.mainFrame;
    const gate = new RemotePlayControlGate(
        pads,
        controlDeps ?? {
            confirm: confirmInDialog(owner),
            stopKey: stopKeyFor(platform),
            setTrayStop: setRemoteControlStop,
            notify: systemNotify,
        },
    );
    ipcMain.removeHandler("aether:remote-play-confirm-control");
    ipcMain.handle("aether:remote-play-confirm-control", (event, displayName: unknown, userId: unknown) => {
        if (!fromOwner(event)) throw new Error("Invalid remote play sender");
        return gate.confirm(displayName, userId);
    });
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
    ipcMain.on("aether:remote-play-pad", (event, op: unknown, seat: unknown, extra: unknown, padType: unknown) => {
        if (!fromOwner(event)) return;
        if (op === "open") pads.openSeat(seat, extra, padType);
        else if (op === "apply") pads.apply(seat, extra);
        else if (op === "close") pads.closeSeat(seat);
        else if (op === "renew") pads.renew();
        else if (op === "desk-open") pads.openDesk(seat);
        else if (op === "desk-apply") pads.applyDesk(seat);
        else if (op === "desk-close") {
            pads.closeDesk();
            gate.stopWatching();
        }
    });
    // Locking the screen takes back control: whoever had it cannot use the computer past the lock screen anyway.
    const locked = (): void => gate.end("locked");
    powerMonitor.on("lock-screen", locked);
    powerMonitor.on("suspend", locked);
    const stop = (): void => {
        pads.stop();
        gate.stopWatching();
    };
    // Controllers, and the keyboard and mouse, belong to the page that opened them.
    owner.on("destroyed", stop);
    owner.on("render-process-gone", stop);
    owner.on("did-start-loading", stop);
    app.on("will-quit", stop);
    owner.once("destroyed", () => {
        powerMonitor.removeListener("lock-screen", locked);
        powerMonitor.removeListener("suspend", locked);
    });
    return pads;
}
