/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeBase64 } from "matrix-js-sdk/src/matrix";

import { PacketKind, RemotePlayChannel } from "./RemotePlayChannel";
import { NEUTRAL_PAD, PadButton, type PadState } from "./RemotePlayPad";
import {
    LOST_SEAT_MS,
    PACKET_BURST,
    RemotePlaySeats,
    SeatsEvent,
    STALE_INPUT_MS,
    type NewGrant,
    type PadSink,
} from "./RemotePlaySeats";

const bob = { userId: "@bob:example.org", deviceId: "BOB1" };
const bobPhone = { userId: "@bob:example.org", deviceId: "BOB2" };
const carol = { userId: "@carol:example.org", deviceId: "CAROL" };
const dave = { userId: "@dave:example.org", deviceId: "DAVE" };
const erin = { userId: "@erin:example.org", deviceId: "ERIN" };

const HOLD_A: PadState = { ...NEUTRAL_PAD, buttons: PadButton.A };
/** A worn stick resting slightly off centre still counts as at rest. */
const DRIFTING: PadState = { ...NEUTRAL_PAD, lx: 3000, ry: -2500, lt: 10 };

class RecordingSink implements PadSink {
    public readonly log: string[] = [];
    public renewals = 0;
    public open(seat: number): void {
        this.log.push(`open ${seat}`);
    }
    public apply(seat: number, state: PadState): void {
        this.log.push(`apply ${seat} ${state.buttons}`);
    }
    public close(seat: number): void {
        this.log.push(`close ${seat}`);
    }
    public renew(): void {
        this.renewals++;
    }
}

/** Holds the next packet's decryption open until the returned function is called. */
function holdDecryption(): () => void {
    const original = RemotePlayChannel.prototype.open;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(RemotePlayChannel.prototype, "open").mockImplementationOnce(async function (
        this: RemotePlayChannel,
        packet: Uint8Array,
    ) {
        const opened = await original.call(this, packet);
        await gate;
        return opened;
    });
    return release;
}

const guestFor = (grant: NewGrant): Promise<RemotePlayChannel> =>
    RemotePlayChannel.create("guest", decodeBase64(grant.grantId), decodeBase64(grant.secret));

describe("RemotePlaySeats", () => {
    let now: number;
    let sink: RecordingSink;
    let seats: RemotePlaySeats;

    /** A guest channel for a new seat of `device`, already at rest so it drives its controller. */
    async function seated(device = bob): Promise<{ guest: RemotePlayChannel; grant: NewGrant }> {
        const grant = (await seats.grant(device))!;
        const guest = await guestFor(grant);
        await seats.take(await guest.sealPad({ sentAt: now, state: NEUTRAL_PAD }), device);
        return { guest, grant };
    }

    const send = async (guest: RemotePlayChannel, state: PadState, from = bob): Promise<Uint8Array | null> =>
        seats.take(await guest.sealPad({ sentAt: now, state }), from);

    beforeEach(() => {
        now = 1000;
        sink = new RecordingSink();
        seats = new RemotePlaySeats(sink, () => now);
    });

    it("waits for a controller at rest, then creates and drives the virtual one", async () => {
        const grant = (await seats.grant(bob))!;
        expect(grant.seat).toBe(2);
        expect(seats.list[0].phase).toBe("waiting");
        const guest = await guestFor(grant);

        // The button pressed to ask to play is still held: nothing reaches the game.
        const waiting = await send(guest, HOLD_A);
        expect(sink.log).toEqual([]);
        expect(await guest.open(waiting!)).toMatchObject({ kind: PacketKind.Ack, ack: { seq: 1, status: "waiting" } });

        now += 300;
        const ack = await send(guest, DRIFTING);
        expect(sink.log).toEqual(["open 2", "apply 2 0"]);
        expect(seats.list[0].phase).toBe("active");
        expect(await guest.open(ack!)).toMatchObject({ ack: { seq: 2, echo: now, status: "applying" } });

        await send(guest, HOLD_A);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        // The same state again changes nothing, and acknowledgements are spaced out.
        expect(await send(guest, HOLD_A)).toBeNull();
        expect(sink.log).toHaveLength(3);
    });

    it("ignores input sealed for a seat from any other device, even the same person's", async () => {
        const grant = (await seats.grant(bob))!;
        const guest = await guestFor(grant);
        const packet = await guest.sealPad({ sentAt: now, state: NEUTRAL_PAD });
        expect(await seats.take(packet, bobPhone)).toBeNull();
        expect(await seats.take(packet, carol)).toBeNull();
        expect(sink.log).toEqual([]);
        // The rightful device still gets through with the same packet.
        await seats.take(packet, bob);
        expect(sink.log).toEqual(["open 2", "apply 2 0"]);
    });

    it("puts a controller at rest when input stops, and wakes it with fresh input", async () => {
        const { guest } = await seated();
        await send(guest, HOLD_A);

        now += STALE_INPUT_MS - 1;
        seats.tick();
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        now += 1;
        seats.tick();
        expect(sink.log.at(-1)).toBe("apply 2 0");
        expect(seats.list[0].phase).toBe("idle");

        await send(guest, HOLD_A);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(seats.list[0].phase).toBe("active");
    });

    it("renews the desktop deadline only while a controller exists", async () => {
        const grant = (await seats.grant(bob))!;
        seats.tick();
        expect(sink.renewals).toBe(0);
        await seats.take(await (await guestFor(grant)).sealPad({ sentAt: now, state: NEUTRAL_PAD }), bob);
        seats.tick();
        expect(sink.renewals).toBe(1);
    });

    it("releases and removes a held controller when the seat ends, and never takes its grant again", async () => {
        const { guest, grant } = await seated();
        await send(guest, HOLD_A);
        const late = await guest.sealPad({ sentAt: now, state: HOLD_A });

        expect(seats.end(grant.grantId)).toMatchObject({ seat: 2, holder: bob });
        expect(sink.log.slice(-2)).toEqual(["apply 2 0", "close 2"]);
        expect(await seats.take(late, bob)).toBeNull();
        expect(sink.log.at(-1)).toBe("close 2");
        expect(seats.end(grant.grantId)).toBeUndefined();
    });

    it("drops a packet that finishes decrypting after its seat ended", async () => {
        const grant = (await seats.grant(bob))!;
        const guest = await guestFor(grant);
        const pending = seats.take(await guest.sealPad({ sentAt: now, state: NEUTRAL_PAD }), bob);
        seats.end(grant.grantId);
        expect(await pending).toBeNull();
        expect(sink.log).toEqual([]);
    });

    describe("input that finishes decrypting", () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("is dropped after a pause and resume", async () => {
            const { guest } = await seated();
            const packet = await guest.sealPad({ sentAt: now, state: HOLD_A });
            const release = holdDecryption();
            const pending = seats.take(packet, bob);
            seats.setPaused(true);
            seats.setPaused(false);
            release();
            expect(await pending).toBeNull();
            expect(sink.log).not.toContain(`apply 2 ${PadButton.A}`);
        });

        it("is dropped once stale", async () => {
            const { guest } = await seated();
            const packet = await guest.sealPad({ sentAt: now, state: HOLD_A });
            const release = holdDecryption();
            const pending = seats.take(packet, bob);
            now += STALE_INPUT_MS;
            release();
            expect(await pending).toBeNull();
            expect(sink.log).not.toContain(`apply 2 ${PadButton.A}`);
        });

        it("is dropped when its sender is no longer routed to its seat", async () => {
            const { guest } = await seated();
            let routed = true;
            const packet = await guest.sealPad({ sentAt: now, state: HOLD_A });
            const release = holdDecryption();
            const pending = seats.take(packet, bob, () => routed);
            routed = false;
            release();
            expect(await pending).toBeNull();
            expect(sink.log).not.toContain(`apply 2 ${PadButton.A}`);
        });

        it("is dropped when it spent too long on the way", async () => {
            const { guest } = await seated();
            now += 1000;
            await send(guest, NEUTRAL_PAD);
            // Sent a while ago, held up in the network, and newer than anything taken since.
            const late = await guest.sealPad({ sentAt: now - STALE_INPUT_MS - 10, state: HOLD_A });
            expect(await seats.take(late, bob)).toBeNull();
            expect(sink.log).not.toContain(`apply 2 ${PadButton.A}`);
            // A packet that came the quick way is taken.
            await send(guest, HOLD_A);
            expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        });

        it("allows for clocks that drift apart over a long game", async () => {
            const { guest } = await seated();
            // The guest's clock runs slow: an hour later it is a second behind, though nothing is delayed.
            let guestClock = now;
            for (let minute = 0; minute < 60; minute++) {
                now += 60_000;
                guestClock += 60_000 - 1000 / 60;
                await seats.take(await guest.sealPad({ sentAt: Math.floor(guestClock), state: NEUTRAL_PAD }), bob);
            }
            await seats.take(await guest.sealPad({ sentAt: Math.floor(guestClock), state: HOLD_A }), bob);
            expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        });

        it("is applied when nothing changed", async () => {
            const { guest } = await seated();
            const packet = await guest.sealPad({ sentAt: now, state: HOLD_A });
            const release = holdDecryption();
            const pending = seats.take(packet, bob, () => true);
            release();
            await pending;
            expect(sink.log).toContain(`apply 2 ${PadButton.A}`);
        });
    });

    it("does not create a controller for a seat that never drove one", async () => {
        const grant = (await seats.grant(bob))!;
        seats.end(grant.grantId);
        expect(sink.log).toEqual([]);
    });

    it("hands out free seats up to the capacity and replaces a device's previous seat", async () => {
        const first = (await seats.grant(bob))!;
        expect((await seats.grant(carol))!.seat).toBe(3);
        expect((await seats.grant(dave))!.seat).toBe(4);
        expect(seats.full).toBe(true);
        expect(await seats.grant(erin)).toBeNull();

        const again = (await seats.grant(bob))!;
        expect(again.seat).toBe(2);
        expect(again.grantId).not.toBe(first.grantId);
        expect(seats.list.filter((seat) => seat.holder === bob)).toHaveLength(1);

        expect(seats.setCapacity(3).map((seat) => seat.seat)).toEqual([4]);
        expect(seats.list.map((seat) => seat.seat)).toEqual([2, 3]);
    });

    it("pauses all input at once and tells guests it is paused", async () => {
        const { guest } = await seated();
        await send(guest, HOLD_A);
        seats.setPaused(true);
        expect(sink.log.at(-1)).toBe("apply 2 0");

        now += 500;
        const ack = await send(guest, HOLD_A);
        expect(sink.log.at(-1)).toBe("apply 2 0");
        expect(await guest.open(ack!)).toMatchObject({ ack: { status: "paused" } });

        seats.setPaused(false);
        await send(guest, HOLD_A);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
    });

    it("limits how fast one seat may send", async () => {
        const { guest } = await seated();
        const packets = await Promise.all(
            Array.from({ length: PACKET_BURST + 5 }, (_, index) =>
                guest.sealPad({ sentAt: now, state: index % 2 ? HOLD_A : NEUTRAL_PAD }),
            ),
        );
        const applied = sink.log.length;
        for (const packet of packets) await seats.take(packet, bob);
        // The burst allowance was partly spent by the first packet; the rest is cut off.
        expect(sink.log.length - applied).toBeLessThan(PACKET_BURST);
        now += 1000;
        await send(guest, HOLD_A);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
    });

    it("starts over from rest when the desktop app lost its controllers", async () => {
        const { guest } = await seated();
        await send(guest, HOLD_A);
        seats.controllersLost();
        expect(seats.list[0].phase).toBe("waiting");
        const before = sink.log.length;
        await send(guest, HOLD_A);
        expect(sink.log).toHaveLength(before);
        await send(guest, NEUTRAL_PAD);
        expect(sink.log.slice(before)).toEqual(["open 2", "apply 2 0"]);
    });

    it("gives up a seat whose guest went silent and reports it", async () => {
        const lost = vi.fn();
        seats.on(SeatsEvent.Lost, lost);
        await seated();
        now += LOST_SEAT_MS;
        seats.tick();
        expect(lost).toHaveBeenCalledWith(expect.objectContaining({ seat: 2, holder: bob }));
        expect(sink.log.slice(-1)).toEqual(["close 2"]);
        expect(seats.list).toEqual([]);
    });

    it("ends a departing device's seats and everything on dispose", async () => {
        await seats.grant(bob);
        await seats.grant(carol);
        expect(seats.endDevice(bob).map((seat) => seat.seat)).toEqual([2]);
        seats.dispose();
        expect(seats.list).toEqual([]);
        expect(await seats.grant(dave)).toBeNull();
    });
});
