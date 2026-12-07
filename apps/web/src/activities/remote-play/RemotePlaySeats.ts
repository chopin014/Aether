/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { decodeBase64, TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import {
    GRANT_ID_BYTES,
    GRANT_SECRET_BYTES,
    grantTagOf,
    PacketKind,
    RemotePlayChannel,
    type SeatStatus,
} from "./RemotePlayChannel";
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
    open(seat: number): void;
    apply(seat: number, state: PadState): void;
    close(seat: number): void;
    /** Says the watchdog here is alive; without it, the desktop app puts every controller at rest by itself. */
    renew(): void;
}

/** Input older than this is not trusted to still be what the guest is doing: the controller is released. */
export const STALE_INPUT_MS = 200;
/** How far two devices' clocks may drift apart each second, with a wide margin, in milliseconds. */
const CLOCK_DRIFT_MS = 0.5;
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
}

/** What a host sends a guest for a new grant. */
export interface NewGrant {
    readonly seat: number;
    readonly grantId: string;
    readonly secret: string;
}

interface Seat {
    readonly seat: number;
    readonly holder: Device;
    readonly grantId: string;
    readonly channel: RemotePlayChannel;
    phase: SeatPhase;
    /** Whether the virtual controller exists. */
    opened: boolean;
    applied: PadState;
    lastInputAt: number;
    lastAckAt: number;
    tokens: number;
    tokensAt: number;
    /**
     * The least (arrival here − sending time there) seen so far, in this device's milliseconds: the two clocks'
     * offset plus the quickest trip. A packet that took much longer than that is old news.
     */
    quickest: number | null;
    quickestAt: number;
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

const info = ({ seat, holder, grantId, phase }: Seat): SeatInfo => ({ seat, holder, grantId, phase });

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
     * most: granting it again replaces its seat, which ends the old grant.
     */
    public async grant(holder: Device): Promise<NewGrant | null> {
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
        const entry: Seat = {
            seat,
            holder,
            grantId,
            channel,
            phase: "waiting",
            opened: false,
            applied: NEUTRAL_PAD,
            lastInputAt: now,
            lastAckAt: -Infinity,
            tokens: PACKET_BURST,
            tokensAt: now,
            quickest: null,
            quickestAt: now,
        };
        this.seats.set(seat, entry);
        this.byTag.set(channel.tag, entry);
        this.emit(SeatsEvent.Changed);
        return { seat, grantId, secret };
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
        }
        this.emit(SeatsEvent.Changed);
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
        if (!opened || opened.kind !== PacketKind.PadState) return null;
        // Decryption takes time. Meanwhile the seat may have ended, input may have been paused or resumed, or the
        // sender may have left; and a packet held up too long is no longer what the guest is doing.
        const receivedAt = this.now();
        if (
            this.seats.get(entry.seat) !== entry ||
            this.epoch !== epoch ||
            receivedAt - arrivedAt >= STALE_INPUT_MS ||
            (stillValid && !stillValid()) ||
            this.delayedInTransit(entry, opened.pad.sentAt, arrivedAt)
        ) {
            return null;
        }
        entry.lastInputAt = receivedAt;
        if (!this.paused) this.drive(entry, opened.pad.state);
        if (receivedAt - entry.lastAckAt < ACK_INTERVAL_MS) return null;
        entry.lastAckAt = receivedAt;
        return entry.channel.sealAck({
            seq: opened.seq,
            echo: opened.pad.sentAt,
            held: this.now() - receivedAt,
            status: this.statusOf(entry),
        });
    }

    /**
     * Whether a packet spent longer on the way than {@link STALE_INPUT_MS} beyond the quickest trip seen: held up in
     * the network, it is no longer what the guest is doing, even if nothing newer has arrived.
     */
    private delayedInTransit(entry: Seat, sentAt: number, arrivedAt: number): boolean {
        // Sending times are the guest's milliseconds, wrapped to 32 bits; the difference is taken the same way.
        const skew = ((Math.floor(arrivedAt) >>> 0) - sentAt) | 0;
        // Clocks drift apart slowly; let the quickest trip seen loosen by a little each second so drift never
        // builds up into false delays. Packets arrive many times a second, so a real quick trip resets it at once.
        const loosened =
            entry.quickest === null ? skew : entry.quickest + ((arrivedAt - entry.quickestAt) / 1000) * CLOCK_DRIFT_MS;
        entry.quickest = Math.min(skew, loosened);
        entry.quickestAt = arrivedAt;
        return skew - entry.quickest >= STALE_INPUT_MS;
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
            this.sink.open(entry.seat);
        }
        entry.phase = "active";
        if (!samePadState(entry.applied, state) || before !== "active") {
            entry.applied = state;
            this.sink.apply(entry.seat, state);
        }
        if (before !== "active") this.emit(SeatsEvent.Changed);
    }

    private rest(entry: Seat): void {
        if (entry.phase === "active") entry.phase = "idle";
        if (entry.opened && !samePadState(entry.applied, NEUTRAL_PAD)) {
            entry.applied = NEUTRAL_PAD;
            this.sink.apply(entry.seat, NEUTRAL_PAD);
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
            if (entry.phase === "active" && silentFor >= STALE_INPUT_MS) {
                this.rest(entry);
                changed = true;
            }
        }
        if ([...this.seats.values()].some((entry) => entry.opened)) this.sink.renew();
        if (changed) this.emit(SeatsEvent.Changed);
    }

    /** Ends every seat and refuses new ones. */
    public dispose(): void {
        this.disposed = true;
        this.endAll();
        this.removeAllListeners();
    }
}
