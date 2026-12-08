import { decodeBase64, TypedEventEmitter } from "matrix-js-sdk/src/matrix";
import type { RemotePlayPadType } from "shared-types";

import {
    GRANT_ID_BYTES,
    GRANT_SECRET_BYTES,
    grantTagOf,
    PacketKind,
    RemotePlayChannel,
    type RumbleState,
    type SeatStatus,
} from "./RemotePlayChannel";
import {
    deskFrame,
    isDeskResting,
    RELEASE_FRAME,
    releasedDesk,
    sameHeld,
    type DeskFrame,
    type DeskState,
} from "./RemotePlayDesk";
import { isPadResting, NEUTRAL_PAD, samePadState, type PadState } from "./RemotePlayPad";
import { HOST_SEAT, MAX_SEAT, randomBase64 } from "./RemotePlayProtocol";

/** A device of a person in the call. */
export interface Device {
    readonly userId: string;
    readonly deviceId: string;
}

export const sameDevice = (a: Device, b: Device): boolean => a.userId === b.userId && a.deviceId === b.deviceId;

/**
 * The host's virtual controllers: each seat has one, created when its guest first drives it and removed when the seat
 * ends. Implemented by the desktop app. A state is always complete.
 */
export interface PadSink {
    open(seat: number, padType?: RemotePlayPadType): void;
    apply(seat: number, state: PadState): void;
    close(seat: number): void;
    /** Says the watchdog here is alive; without it, the desktop app puts every controller at rest by itself. */
    renew(): void;
    /**
     * The keyboard and mouse of the one guest given control. The desktop app makes them only once the host confirmed
     * that guest with it, and lets go of every key and button when renewals stop, like the controllers.
     */
    openDesk(): void;
    /** Holds exactly the frame's keys and buttons, and moves the pointer and wheel by its amounts. */
    applyDesk(frame: DeskFrame): void;
    closeDesk(): void;
}

/** Input older than this is not trusted to still be what the guest is doing: the controller is released. */
export const STALE_INPUT_MS = 200;
/** A seat whose guest sent nothing for this long is given up: their app or their connection is gone. */
export const LOST_SEAT_MS = 30_000;
/** The host tells a guest what it took at most this often. */
export const ACK_INTERVAL_MS = 200;
/** Each seat may send this many packets a second on average, in bursts of up to {@link PACKET_BURST}. */
export const PACKET_RATE = 150;
export const PACKET_BURST = 20;

export type SeatPhase =
    /** Granted; waiting for the guest's controller to be at rest before it drives anything. */
    | "waiting"
    /** Fresh input drives the controller. */
    | "active"
    /** Input stopped arriving: the controller is held at rest until it does again. */
    | "idle";

/** What the interface shows about a seat. */
export interface SeatInfo {
    readonly seat: number;
    readonly holder: Device;
    readonly grantId: string;
    readonly phase: SeatPhase;
    /** Whether this guest may use the keyboard and mouse; null if not, otherwise how that input is doing. */
    readonly control: SeatPhase | null;
}

/** What a host sends a guest for a new grant. */
export interface NewGrant {
    readonly seat: number;
    readonly grantId: string;
    readonly secret: string;
    readonly control: boolean;
}

/** The keyboard and mouse of a seat given control. */
interface Desk {
    /** Waiting for nothing to be held, as for a controller; then driven by fresh input, or idle without it. */
    phase: SeatPhase;
    /** Whether the desktop app's keyboard and mouse exist. */
    opened: boolean;
    /** The keys and buttons last written; null when unknown, so the next state is written. */
    applied: DeskState | null;
    /** The totals the pointer and wheel were last moved to; null to take the next state's as they are, unmoved. */
    base: DeskState | null;
    lastInputAt: number;
}

const RUMBLE_INTERVAL_MS = 50;
const SILENT_MOTORS: RumbleState = { strong: 0, weak: 0 };

interface Seat {
    readonly seat: number;
    readonly holder: Device;
    readonly grantId: string;
    readonly channel: RemotePlayChannel;
    readonly padType: RemotePlayPadType;
    phase: SeatPhase;
    /** Whether the virtual controller exists. */
    opened: boolean;
    /** What was last written to the virtual controller; null when that is unknown, so the next state is written. */
    applied: PadState | null;
    /** When anything last came from the guest: a seat lives while it does. */
    lastInputAt: number;
    /** When a controller state last came. */
    padInputAt: number;
    lastAckAt: number;
    rumble: RumbleState;
    rumbleSent: boolean;
    rumbleInFlight: boolean;
    rumbleSentAt: number;
    tokens: number;
    tokensAt: number;
    /** Present when the guest was given control of the keyboard and mouse. */
    readonly desk: Desk | null;
}

export enum SeatsEvent {
    Changed = "changed",
    /** A seat ended on its own (its guest went silent); the host should tell the guest. */
    Lost = "lost",
}

type Events = {
    [SeatsEvent.Changed]: () => void;
    [SeatsEvent.Lost]: (seat: SeatInfo) => void;
};

const info = ({ seat, holder, grantId, phase, desk }: Seat): SeatInfo => ({
    seat,
    holder,
    grantId,
    phase,
    control: desk?.phase ?? null,
});

/**
 * The host's side of remote play: who holds which seat, and what reaches each virtual controller.
 *
 * - Only a packet sealed with a seat's own grant secret, from the device the seat was granted to, moves its controller,
 *   and only while it is newer than everything taken before.
 * - A seat starts driving its controller only once the guest's controller is at rest, so whatever the guest held to
 *   ask to play does not reach the game.
 * - A controller with no fresh input for {@link STALE_INPUT_MS} is put at rest, so a dropped connection never leaves a
 *   button held. The desktop app does the same on its own if this watchdog stops running.
 * - Ending a seat puts its controller at rest and removes it, and its grant can never be used again.
 */
export class RemotePlaySeats extends TypedEventEmitter<SeatsEvent, Events> {
    private readonly seats = new Map<number, Seat>();
    private readonly byTag = new Map<string, Seat>();
    private paused = false;
    /** Changes whenever input taken before must no longer move a controller: on pause, resume or lost controllers. */
    private epoch = 0;
    private disposed = false;

    public constructor(
        private readonly sink: PadSink,
        private readonly now: () => number = () => performance.now(),
        /** Seats available, counting the host's. */
        private maxSeats = MAX_SEAT,
    ) {
        super();
    }

    public get list(): SeatInfo[] {
        return [...this.seats.values()].sort((a, b) => a.seat - b.seat).map(info);
    }

    public get capacity(): number {
        return this.maxSeats;
    }

    /** Whether another guest can be seated. */
    public get full(): boolean {
        return this.freeSeat() === null;
    }

    /** Whether remote input is paused: every controller is held at rest. */
    public get isPaused(): boolean {
        return this.paused;
    }

    public holderOf(device: Device): SeatInfo | undefined {
        return this.list.find((seat) => sameDevice(seat.holder, device));
    }

    /** The seat given control of the keyboard and mouse, if any: only one at a time. */
    public get controlHolder(): SeatInfo | undefined {
        return this.list.find((seat) => seat.control !== null);
    }

    /** Changes how many seats there are; seats beyond the new limit end. Returns those. */
    public setCapacity(seats: number): SeatInfo[] {
        this.maxSeats = Math.max(HOST_SEAT + 1, Math.min(MAX_SEAT, Math.floor(seats)));
        const ended = this.list.filter((seat) => seat.seat > this.maxSeats);
        for (const seat of ended) this.end(seat.grantId);
        this.emit(SeatsEvent.Changed);
        return ended;
    }

    private freeSeat(): number | null {
        for (let seat = HOST_SEAT + 1; seat <= this.maxSeats; seat++) if (!this.seats.has(seat)) return seat;
        return null;
    }

    /**
     * Seats a guest device, returning what to send it, or null when every seat is taken. A device holds one seat at
     * most: granting it again replaces its seat, which ends the old grant. With `control`, the guest may also use the
     * keyboard and mouse, unless another seat has that already: then the grant gives a controller only.
     */
    public async grant(
        holder: Device,
        control = false,
        padType: RemotePlayPadType = "xbox360",
    ): Promise<NewGrant | null> {
        if (this.disposed) return null;
        const previous = this.holderOf(holder);
        if (previous) this.end(previous.grantId);
        const grantId = randomBase64(GRANT_ID_BYTES);
        const secret = randomBase64(GRANT_SECRET_BYTES);
        const channel = await RemotePlayChannel.create("host", decodeBase64(grantId), decodeBase64(secret));
        // Another grant may have taken the last seat, or this device's, while the keys were made.
        const seat = this.freeSeat();
        if (seat === null || this.disposed || this.holderOf(holder)) return null;
        const now = this.now();
        const withControl = control && !this.controlHolder;
        const entry: Seat = {
            seat,
            holder,
            grantId,
            channel,
            padType,
            phase: "waiting",
            opened: false,
            applied: NEUTRAL_PAD,
            lastInputAt: now,
            padInputAt: now,
            lastAckAt: -Infinity,
            rumble: SILENT_MOTORS,
            rumbleSent: false,
            rumbleInFlight: false,
            rumbleSentAt: -Infinity,
            tokens: PACKET_BURST,
            tokensAt: now,
            desk: withControl ? { phase: "waiting", opened: false, applied: null, base: null, lastInputAt: now } : null,
        };
        this.seats.set(seat, entry);
        this.byTag.set(channel.tag, entry);
        this.emit(SeatsEvent.Changed);
        return { seat, grantId, secret, control: withControl };
    }

    /** Ends a seat: its controller goes to rest and is removed. Returns the seat it ended, if any. */
    public end(grantId: string): SeatInfo | undefined {
        const entry = [...this.seats.values()].find((seat) => seat.grantId === grantId);
        if (!entry) return undefined;
        this.seats.delete(entry.seat);
        this.byTag.delete(entry.channel.tag);
        if (entry.opened) {
            this.sink.apply(entry.seat, NEUTRAL_PAD);
            this.sink.close(entry.seat);
        }
        if (entry.desk?.opened) {
            this.sink.applyDesk(RELEASE_FRAME);
            this.sink.closeDesk();
        }
        this.emit(SeatsEvent.Changed);
        return info(entry);
    }

    /** Ends every seat held by a device, for example when it leaves the call. */
    public endDevice(device: Device): SeatInfo[] {
        return this.list.filter((seat) => sameDevice(seat.holder, device) && this.end(seat.grantId));
    }

    public endAll(): SeatInfo[] {
        return this.list.filter((seat) => this.end(seat.grantId));
    }

    /** Pauses or resumes all remote input. Pausing puts every controller at rest at once. */
    public setPaused(paused: boolean): void {
        if (this.paused === paused) return;
        this.paused = paused;
        this.epoch++;
        if (paused) for (const entry of this.seats.values()) this.rest(entry);
        this.emit(SeatsEvent.Changed);
    }

    /** Puts every controller at rest now, as the watchdog would; input that arrives later drives them again. */
    public restAll(): void {
        this.epoch++;
        for (const entry of this.seats.values()) this.rest(entry);
        this.emit(SeatsEvent.Changed);
    }

    /**
     * The desktop app lost its virtual controllers (its helper stopped): they must be made again before use, starting
     * from a controller at rest.
     */
    public controllersLost(): void {
        this.epoch++;
        for (const entry of this.seats.values()) {
            entry.opened = false;
            entry.applied = NEUTRAL_PAD;
            entry.phase = "waiting";
            entry.rumble = SILENT_MOTORS;
            if (entry.desk) {
                entry.desk.opened = false;
                entry.desk.applied = null;
                entry.desk.base = null;
                entry.desk.phase = "waiting";
            }
        }
        this.emit(SeatsEvent.Changed);
    }

    /**
     * The desktop app put a seat's controller at rest by itself, as renewals stopped arriving for a while. By the time
     * this is heard a newer state may already have been written, so what the controller holds is unknown: the next
     * state is written whatever it is, a release too.
     */
    public controllerRested(seat: number): void {
        for (const entry of this.seats.values()) {
            if (entry.seat === seat && entry.opened) entry.applied = null;
        }
    }

    /**
     * The desktop app let go of the keyboard and mouse by itself, as renewals stopped: the next state is written
     * whatever it is, and movement meanwhile is not caught up.
     */
    public deskRested(): void {
        for (const entry of this.seats.values()) {
            if (!entry.desk?.opened) continue;
            entry.desk.applied = null;
            entry.desk.base = null;
        }
    }

    /** Takes the helper's current motor state for this seat's open controller. */
    public setRumble(seat: number, state: RumbleState): void {
        const entry = this.seats.get(seat);
        if (entry?.opened) entry.rumble = state;
    }

    /** Sends current rumble at most every 50 ms per seat, including one release when it stops. */
    public sendRumble(send: (seat: SeatInfo, packet: Uint8Array) => void): void {
        const now = this.now();
        for (const entry of this.seats.values()) {
            const state = entry.phase === "active" ? entry.rumble : SILENT_MOTORS;
            const vibrating = state.strong !== 0 || state.weak !== 0;
            if (
                entry.rumbleInFlight ||
                (!vibrating && !entry.rumbleSent) ||
                now - entry.rumbleSentAt < RUMBLE_INTERVAL_MS
            )
                continue;
            entry.rumbleInFlight = true;
            entry.rumbleSentAt = now;
            const epoch = this.epoch;
            void entry.channel
                .sealRumble(state)
                .then((packet) => {
                    if (this.seats.get(entry.seat) !== entry) return;
                    if (vibrating && (epoch !== this.epoch || entry.phase !== "active")) return;
                    entry.rumbleSent = vibrating;
                    send(info(entry), packet);
                })
                .catch(() => {
                    // The guest's short effect expires if the channel can no longer send.
                })
                .finally(() => {
                    entry.rumbleInFlight = false;
                });
        }
    }

    private takeToken(entry: Seat, now: number): boolean {
        entry.tokens = Math.min(PACKET_BURST, entry.tokens + ((now - entry.tokensAt) * PACKET_RATE) / 1000);
        entry.tokensAt = now;
        if (entry.tokens < 1) return false;
        entry.tokens -= 1;
        return true;
    }

    /**
     * Takes a controller packet from a device. Returns an acknowledgement to send back to it, when one is due.
     * Anything not sealed for a seat that device holds is ignored.
     *
     * @param stillValid - checked once the packet is decrypted: whether its sender is still routed as it was when the
     *     packet arrived. A packet that fails it is dropped.
     */
    public async take(packet: Uint8Array, from: Device, stillValid?: () => boolean): Promise<Uint8Array | null> {
        const arrivedAt = this.now();
        const tag = grantTagOf(packet);
        const entry = tag === null ? undefined : this.byTag.get(tag);
        if (!entry || !sameDevice(entry.holder, from) || !this.takeToken(entry, arrivedAt)) return null;
        const epoch = this.epoch;
        const opened = await entry.channel.open(packet);
        if (!opened || (opened.kind !== PacketKind.PadState && opened.kind !== PacketKind.DeskState)) return null;
        // Keyboard and mouse states count only from the guest given control.
        if (opened.kind === PacketKind.DeskState && !entry.desk) return null;
        // Decryption takes time. Meanwhile the seat may have ended, input may have been paused or resumed, or the
        // sender may have left; and a packet held up too long here is no longer what the guest is doing.
        // A packet delayed in the network is still taken when it is the newest: it is the guest's real input, the
        // two devices' clocks cannot be compared to tell its age, and a stale press it brings is released by the
        // watchdog within STALE_INPUT_MS.
        const receivedAt = this.now();
        if (
            this.seats.get(entry.seat) !== entry ||
            this.epoch !== epoch ||
            receivedAt - arrivedAt >= STALE_INPUT_MS ||
            (stillValid && !stillValid())
        ) {
            return null;
        }
        entry.lastInputAt = receivedAt;
        let sentAt: number;
        if (opened.kind === PacketKind.DeskState) {
            entry.desk!.lastInputAt = receivedAt;
            if (!this.paused) this.driveDesk(entry, entry.desk!, opened.desk.state);
            sentAt = opened.desk.sentAt;
        } else {
            entry.padInputAt = receivedAt;
            if (!this.paused) this.drive(entry, opened.pad.state);
            sentAt = opened.pad.sentAt;
        }
        if (receivedAt - entry.lastAckAt < ACK_INTERVAL_MS) return null;
        entry.lastAckAt = receivedAt;
        return entry.channel.sealAck({
            seq: opened.seq,
            echo: sentAt,
            held: this.now() - receivedAt,
            status: this.statusOf(entry),
        });
    }

    private statusOf(entry: Seat): SeatStatus {
        if (this.paused) return "paused";
        return entry.phase === "waiting" ? "waiting" : "applying";
    }

    private drive(entry: Seat, state: PadState): void {
        const before = entry.phase;
        if (before === "waiting" && !isPadResting(state)) return;
        if (!entry.opened) {
            entry.opened = true;
            this.sink.open(entry.seat, entry.padType);
        }
        entry.phase = "active";
        if (!entry.applied || !samePadState(entry.applied, state) || before !== "active") {
            entry.applied = state;
            this.sink.apply(entry.seat, state);
        }
        if (before !== "active") this.emit(SeatsEvent.Changed);
    }

    private driveDesk(entry: Seat, desk: Desk, state: DeskState): void {
        const before = desk.phase;
        if (before === "waiting" && !isDeskResting(state)) {
            // Whatever moved meanwhile is not caught up once it starts.
            desk.base = state;
            return;
        }
        if (!desk.opened) {
            desk.opened = true;
            this.sink.openDesk();
        }
        desk.phase = "active";
        const frame = deskFrame(state, desk.base ?? state);
        desk.base = state;
        const moved = frame.dx !== 0 || frame.dy !== 0 || frame.wheel !== 0 || frame.hwheel !== 0;
        if (moved || !desk.applied || !sameHeld(desk.applied, state) || before !== "active") {
            desk.applied = state;
            this.sink.applyDesk(frame);
        }
        if (before !== "active") this.emit(SeatsEvent.Changed);
    }

    private rest(entry: Seat): void {
        this.restPad(entry);
        if (entry.desk) this.restDesk(entry.desk);
    }

    private restPad(entry: Seat): void {
        if (entry.phase === "active") entry.phase = "idle";
        if (entry.opened && (!entry.applied || !samePadState(entry.applied, NEUTRAL_PAD))) {
            entry.applied = NEUTRAL_PAD;
            this.sink.apply(entry.seat, NEUTRAL_PAD);
        }
    }

    /** Lets go of every key and button. Movement while at rest is not caught up later. */
    private restDesk(desk: Desk): void {
        if (desk.phase === "active") desk.phase = "idle";
        desk.base = null;
        if (desk.opened && (!desk.applied || !isDeskResting(desk.applied))) {
            desk.applied = desk.applied ? releasedDesk(desk.applied) : null;
            this.sink.applyDesk(RELEASE_FRAME);
        }
    }

    /**
     * The watchdog: call it every 50 ms or so. Puts controllers without fresh input at rest, ends seats whose guests
     * went silent, and renews the desktop app's own deadline while it runs.
     */
    public tick(): void {
        const now = this.now();
        let changed = false;
        // Ending a seat while iterating is safe: a Map visits each remaining entry once.
        for (const entry of this.seats.values()) {
            const silentFor = now - entry.lastInputAt;
            if (silentFor >= LOST_SEAT_MS) {
                const ended = this.end(entry.grantId);
                if (ended) this.emit(SeatsEvent.Lost, ended);
                continue;
            }
            if (entry.phase === "active" && now - entry.padInputAt >= STALE_INPUT_MS) {
                this.restPad(entry);
                changed = true;
            }
            // The keyboard and mouse go quiet on their own whenever the guest lets go of them, controller or not.
            if (entry.desk?.phase === "active" && now - entry.desk.lastInputAt >= STALE_INPUT_MS) {
                this.restDesk(entry.desk);
                changed = true;
            }
        }
        if ([...this.seats.values()].some((entry) => entry.opened || entry.desk?.opened)) this.sink.renew();
        if (changed) this.emit(SeatsEvent.Changed);
    }

    /** Ends every seat and refuses new ones. */
    public dispose(): void {
        this.disposed = true;
        this.endAll();
        this.removeAllListeners();
    }
}
