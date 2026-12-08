import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeBase64 } from "matrix-js-sdk/src/matrix";

import { PacketKind, RemotePlayChannel } from "./RemotePlayChannel";
import {
    DeskButton,
    hasKey,
    NEUTRAL_DESK,
    usageOfCode,
    withKey,
    type DeskFrame,
    type DeskState,
} from "./RemotePlayDesk";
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
    public readonly frames: DeskFrame[] = [];
    public openDesk(): void {
        this.log.push("open desk");
    }
    public applyDesk(frame: DeskFrame): void {
        this.frames.push(frame);
        this.log.push(`desk ${frame.buttons} ${frame.dx},${frame.dy}`);
    }
    public closeDesk(): void {
        this.log.push("close desk");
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

    it("releases only withdrawn input and filters sealed packets from the current seat", async () => {
        const grant = (await seats.grant(bob, true, "xbox360", true))!;
        const guest = await guestFor(grant);
        const w = usageOfCode("KeyW")!;
        const held = { ...NEUTRAL_DESK, keys: withKey(NEUTRAL_DESK.keys, w, true), buttons: DeskButton.Left, x: 10 };
        const desk = async (state: DeskState, revision: number): Promise<void> => {
            await seats.take(await guest.sealDesk({ sentAt: now, state, revision }), bob);
        };
        await send(guest, NEUTRAL_PAD);
        await send(guest, HOLD_A);
        await desk(NEUTRAL_DESK, 0);
        await desk(held, 0);
        expect(sink.log).toContain(`apply 2 ${PadButton.A}`);
        expect(hasKey(sink.frames.at(-1)!.keys, w)).toBe(true);

        seats.setPermissions(grant.grantId, { controller: false, keyboard: false, mouse: true, clipboard: false });
        expect(sink.log).toContain("apply 2 0");
        expect(sink.frames.at(-1)).toMatchObject({ buttons: DeskButton.Left, dx: 0 });
        expect(hasKey(sink.frames.at(-1)!.keys, w)).toBe(false);
        const before = sink.log.length;
        await seats.take(await guest.sealPad({ sentAt: now, state: HOLD_A, revision: 1 }), bob);
        await desk(held, 1);
        expect(sink.log).toHaveLength(before);
        await desk({ ...held, x: 15 }, 1);
        expect(sink.frames.at(-1)).toMatchObject({ buttons: DeskButton.Left, dx: 5 });
        expect(hasKey(sink.frames.at(-1)!.keys, w)).toBe(false);

        seats.setPermissions(grant.grantId, { controller: false, keyboard: true, mouse: false, clipboard: false });
        expect(sink.frames.at(-1)).toMatchObject({ buttons: 0, dx: 0 });
        const after = sink.log.length;
        await desk(held, 1);
        await desk(held, 2);
        expect(sink.log).toHaveLength(after);
        await desk(NEUTRAL_DESK, 2);
        await desk(held, 2);
        expect(sink.frames.at(-1)).toMatchObject({ buttons: 0, dx: 0 });
        expect(hasKey(sink.frames.at(-1)!.keys, w)).toBe(true);

        seats.setPermissions(grant.grantId, { controller: false, keyboard: false, mouse: false, clipboard: false });
        expect(sink.log.at(-1)).toBe("close desk");
        expect(hasKey(sink.frames.at(-1)!.keys, w)).toBe(false);
        now += 1000;
        const ack = await seats.take(await guest.sealHeartbeat(now), bob);
        expect(await guest.open(ack!)).toMatchObject({ kind: PacketKind.Ack, ack: { echo: now } });
        expect(seats.list[0]).toMatchObject({ grantId: grant.grantId, revision: 3 });
    });

    it("does not apply an authenticated input from an old permission revision", async () => {
        const grant = (await seats.grant(bob, false, "xbox360", true))!;
        const guest = await guestFor(grant);
        await send(guest, NEUTRAL_PAD);
        const stale = await guest.sealPad({ sentAt: now, state: HOLD_A, revision: 0 });
        seats.setPermissions(grant.grantId, { controller: true, keyboard: false, mouse: false, clipboard: true });
        await seats.take(stale, bob);
        expect(sink.log).toEqual(["open 2", "apply 2 0"]);
        await seats.take(await guest.sealPad({ sentAt: now, state: HOLD_A, revision: 1 }), bob);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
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

    it("applies a held state again after the desktop app put the controller at rest by itself", async () => {
        const { guest } = await seated();
        await send(guest, HOLD_A);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        // This page stalled past the app's deadline; the guest's next state is still the same press.
        seats.controllerRested(2);
        now += 50;
        await send(guest, HOLD_A);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(sink.log.filter((line) => line === `apply 2 ${PadButton.A}`)).toHaveLength(2);
    });

    it("applies a release heard after the rest report crossed a newer press", async () => {
        const { guest } = await seated();
        // The desktop app rested the controller; before that is heard here, a press was written again.
        await send(guest, HOLD_A);
        seats.controllerRested(2);
        now += 50;
        await send(guest, NEUTRAL_PAD);
        expect(sink.log.at(-1)).toBe("apply 2 0");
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

    describe("control of the keyboard and mouse", () => {
        const holdW = (totals: Partial<DeskState> = {}): DeskState => ({
            ...NEUTRAL_DESK,
            keys: withKey(NEUTRAL_DESK.keys, usageOfCode("KeyW")!, true),
            ...totals,
        });
        const sendDesk = async (guest: RemotePlayChannel, state: DeskState, from = bob): Promise<Uint8Array | null> =>
            seats.take(await guest.sealDesk({ sentAt: now, state }), from);

        it("gives it to one seat at a time, and only when asked", async () => {
            const plain = (await seats.grant(carol))!;
            expect(plain.control).toBe(false);
            const first = (await seats.grant(bob, true))!;
            expect(first.control).toBe(true);
            expect(seats.controlHolder?.grantId).toBe(first.grantId);
            const second = (await seats.grant(dave, true))!;
            expect(second.control).toBe(false);
            seats.end(first.grantId);
            expect(seats.controlHolder).toBeUndefined();
        });

        it("ignores keyboard input from a seat without control", async () => {
            const grant = (await seats.grant(bob))!;
            const guest = await guestFor(grant);
            expect(await sendDesk(guest, NEUTRAL_DESK)).toBeNull();
            expect(sink.log).toEqual([]);
        });

        it("waits for nothing held, then moves by the totals' difference, not from where they began", async () => {
            const grant = (await seats.grant(bob, true))!;
            const guest = await guestFor(grant);
            // The key held while asking does not reach the computer, and the movement meanwhile is not caught up.
            await sendDesk(guest, holdW({ x: 500 }));
            expect(sink.log).toEqual([]);
            expect(seats.list[0].control).toBe("waiting");
            await sendDesk(guest, { ...NEUTRAL_DESK, x: 520, y: 4 });
            expect(sink.log).toEqual(["open desk", "desk 0 20,4"]);
            expect(seats.list[0].control).toBe("active");
            await sendDesk(guest, { ...holdW({ x: 520, y: 4 }), buttons: DeskButton.Left });
            expect(sink.frames.at(-1)).toMatchObject({ buttons: DeskButton.Left, dx: 0, dy: 0 });
            // Nothing new, nothing written.
            await sendDesk(guest, { ...holdW({ x: 520, y: 4 }), buttons: DeskButton.Left });
            expect(sink.frames).toHaveLength(2);
        });

        it("lets go of every key when input stops, without catching up movement afterwards", async () => {
            const grant = (await seats.grant(bob, true))!;
            const guest = await guestFor(grant);
            await sendDesk(guest, NEUTRAL_DESK);
            await sendDesk(guest, holdW());
            now += STALE_INPUT_MS;
            seats.tick();
            expect(sink.frames.at(-1)).toMatchObject({ buttons: 0, dx: 0, dy: 0 });
            expect(sink.frames.at(-1)!.keys.every((byte) => byte === 0)).toBe(true);
            expect(seats.list[0].control).toBe("idle");
            // Input comes back far away: it starts from there.
            await sendDesk(guest, holdW({ x: 3000 }));
            expect(sink.frames.at(-1)).toMatchObject({ dx: 0 });
            expect(seats.list[0].control).toBe("active");
        });

        it("keeps the controller fresh apart from the keyboard", async () => {
            const grant = (await seats.grant(bob, true))!;
            const guest = await guestFor(grant);
            await seats.take(await guest.sealPad({ sentAt: now, state: NEUTRAL_PAD }), bob);
            await send(guest, HOLD_A);
            await sendDesk(guest, NEUTRAL_DESK);
            // Only keyboard input keeps coming: the controller still goes to rest on time.
            now += STALE_INPUT_MS;
            await sendDesk(guest, { ...NEUTRAL_DESK, x: 1 });
            seats.tick();
            expect(sink.log).toContain("apply 2 0");
        });

        it("lets go and removes the keyboard and mouse with the seat, and when paused", async () => {
            const grant = (await seats.grant(bob, true))!;
            const guest = await guestFor(grant);
            await sendDesk(guest, NEUTRAL_DESK);
            await sendDesk(guest, holdW());
            seats.setPaused(true);
            expect(sink.log.at(-1)).toBe("desk 0 0,0");
            // Paused: nothing reaches the computer.
            await sendDesk(guest, holdW({ x: 50 }));
            expect(sink.log.at(-1)).toBe("desk 0 0,0");
            seats.setPaused(false);
            seats.end(grant.grantId);
            expect(sink.log.slice(-2)).toEqual(["desk 0 0,0", "close desk"]);
        });

        it("writes the next state after the desktop app let go by itself", async () => {
            const grant = (await seats.grant(bob, true))!;
            const guest = await guestFor(grant);
            await sendDesk(guest, NEUTRAL_DESK);
            await sendDesk(guest, holdW());
            const written = sink.frames.length;
            seats.deskRested();
            await sendDesk(guest, holdW());
            expect(sink.frames).toHaveLength(written + 1);
        });
    });
});
