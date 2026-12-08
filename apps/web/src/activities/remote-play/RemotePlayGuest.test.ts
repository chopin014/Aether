import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RemotePlayChannel } from "./RemotePlayChannel";
import {
    advance,
    FakeCall,
    FakeGamepad,
    FakeTransport,
    RecordingSink,
    settle,
    type FakeControl,
} from "./remote-play-mocks";
import { ACK_TIMEOUT_MS, GuestEvent, HEARTBEAT_MS, REQUEST_TIMEOUT_MS, RemotePlayGuest } from "./RemotePlayGuest";
import { OFFER_EXPIRY_MS } from "./RemotePlayProtocol";
import { RemotePlayHost } from "./RemotePlayHost";
import { PadButton } from "./RemotePlayPad";
import { LOST_SEAT_MS } from "./RemotePlaySeats";

const alice = { userId: "@alice:example.org", deviceId: "ALICE" };
const bob = { userId: "@bob:example.org", deviceId: "BOB" };

const A = 0;
const B = 1;

describe("RemotePlayGuest", () => {
    let call: FakeCall;
    let sink: RecordingSink;
    let host: RemotePlayHost;
    let hostControl: FakeControl;
    let guest: RemotePlayGuest;
    let pads: (FakeGamepad | null)[];

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        call = new FakeCall();
        sink = new RecordingSink();
        const hostSide = call.join(alice);
        hostControl = hostSide.control;
        host = new RemotePlayHost({ ...hostSide, sink, trustOf: async () => "signed", now: () => Date.now() });
        host.setTransport(hostSide.transport);
        const guestSide = call.join(bob);
        pads = [new FakeGamepad(), new FakeGamepad()];
        guest = new RemotePlayGuest({ ...guestSide, gamepads: () => pads, now: () => Date.now() });
        guest.setTransport(guestSide.transport);
        await settle();
    });

    afterEach(() => {
        guest.dispose();
        host.stop();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    async function play(padIndex = 0): Promise<void> {
        await guest.request(alice, padIndex);
        await settle();
        await host.allow(host.requests[0].requestId);
        await advance(50);
        await advance(50);
    }

    /** Holds the guest's next sealed packet until the returned function is called. */
    function holdNextSeal(): () => void {
        const channel = (guest as unknown as { playing: { channel: { sealPad: (p: unknown) => Promise<Uint8Array> } } })
            .playing.channel;
        const seal = channel.sealPad.bind(channel);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        vi.spyOn(channel, "sealPad").mockImplementationOnce(async (pad) => {
            const packet = await seal(pad);
            await gate;
            return packet;
        });
        return release;
    }

    const pressedWith = (button: number): string[] =>
        sink.log.filter((line) => line.startsWith("apply 2 ") && Number(line.slice(8)) & button);

    it("renews short effects on the controller selected to play and resets it on zero", async () => {
        await play(1);
        host.controllerRumble(2, { strong: 255, weak: 51 });
        await advance(100);
        const actuator = pads[1]!.vibrationActuator;
        expect(actuator.playEffect).toHaveBeenCalledWith("dual-rumble", {
            duration: expect.any(Number),
            strongMagnitude: 1,
            weakMagnitude: 0.2,
        });
        expect(actuator.playEffect.mock.calls.length).toBeGreaterThan(1);
        expect(pads[0]!.vibrationActuator.playEffect).not.toHaveBeenCalled();
        host.controllerRumble(2, { strong: 0, weak: 0 });
        await advance(70);
        expect(actuator.reset).toHaveBeenCalledOnce();
        const plays = actuator.playEffect.mock.calls.length;
        await advance(150);
        expect(actuator.playEffect).toHaveBeenCalledTimes(plays);
    });

    it("lets the last effect expire if a stop packet is lost", async () => {
        await play();
        const actuator = pads[0]!.vibrationActuator;
        let motorUntil = 0;
        actuator.playEffect.mockImplementation(async (_effect, parameters) => {
            motorUntil = Date.now() + (parameters?.duration ?? 0);
            return "complete";
        });
        host.controllerRumble(2, { strong: 255, weak: 0 });
        await advance(65);
        expect(motorUntil).toBeGreaterThan(Date.now());
        call.dropInput = (from) => from === FakeCall.identityOf(alice);
        host.controllerRumble(2, { strong: 0, weak: 0 });
        const plays = actuator.playEffect.mock.calls.length;
        await advance(200);
        expect(motorUntil).toBeLessThan(Date.now());
        expect(actuator.playEffect).toHaveBeenCalledTimes(plays);
        expect(actuator.reset).not.toHaveBeenCalled();
    });

    it.each(["blur", "pause", "unplug", "offline", "leave"] as const)("stops vibrating on %s", async (reason) => {
        await play();
        const actuator = pads[0]!.vibrationActuator;
        host.controllerRumble(2, { strong: 255, weak: 0 });
        await advance(70);
        expect(actuator.playEffect).toHaveBeenCalled();
        switch (reason) {
            case "blur":
                guest.setFocused(false);
                break;
            case "pause":
                host.setPaused(true);
                break;
            case "unplug":
                pads[0] = null;
                guest.checkControllers();
                break;
            case "offline":
                call.transportOf(FakeCall.identityOf(bob))!.setConnected(false);
                break;
            case "leave":
                guest.leave();
                break;
        }
        await advance(60);
        expect(actuator.reset).toHaveBeenCalledOnce();
        const plays = actuator.playEffect.mock.calls.length;
        await advance(150);
        expect(actuator.playEffect).toHaveBeenCalledTimes(plays);
    });

    it("asks to play only on a new button press, naming the controller pressed", async () => {
        pads[0]!.press(A);
        const onPress = vi.fn();
        guest.watchForJoin(true, onPress);
        // A button already held when watching starts does not count.
        await advance(200);
        expect(onPress).not.toHaveBeenCalled();
        pads[1]!.press(B);
        await advance(60);
        expect(onPress).toHaveBeenCalledExactlyOnceWith(1);

        guest.watchForJoin(false);
        pads[1]!.press(B, false);
        await advance(60);
        pads[1]!.press(B);
        await advance(60);
        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it("does not ask to play on a press while the app has no focus, nor on that button held after", async () => {
        const onPress = vi.fn();
        guest.watchForJoin(true, onPress);
        guest.setFocused(false);
        pads[0]!.press(A);
        await advance(200);
        guest.setFocused(true);
        await advance(200);
        expect(onPress).not.toHaveBeenCalled();
        pads[0]!.press(A, false);
        await advance(60);
        pads[0]!.press(A);
        await advance(60);
        expect(onPress).toHaveBeenCalledExactlyOnceWith(0);
    });

    it("does not ask to play on a button pressed elsewhere and still held on coming back", async () => {
        const onPress = vi.fn();
        guest.watchForJoin(true, onPress);
        await advance(60);
        // Focus leaves and comes back between two looks of the join watch.
        guest.setFocused(false);
        pads[0]!.press(A);
        guest.setFocused(true);
        await advance(200);
        expect(onPress).not.toHaveBeenCalled();
    });

    it("does not ask to play while focus moves between the app's windows", async () => {
        const onPress = vi.fn();
        guest.watchForJoin(true, onPress);
        await advance(60);
        guest.focusMoving();
        pads[0]!.press(A);
        await advance(200);
        expect(onPress).not.toHaveBeenCalled();
    });

    it("holds the last state while focus moves between the app's windows, reading nothing new", async () => {
        await play();
        pads[0]!.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        guest.focusMoving();
        // The window taking focus is the only one that sees the controller; a new press is not read meanwhile.
        const pad = pads[0];
        pads[0] = null;
        await advance(300);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(guest.phase).toMatchObject({ kind: "playing", controllerConnected: true });
        pads[0] = pad;
        pad!.press(B);
        guest.setFocused(true);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A | PadButton.B}`);
    });

    it("drops a press still being sealed when focus starts moving, holding only what went out", async () => {
        await play();
        expect(sink.log.at(-1)).toBe("apply 2 0");
        const release = holdNextSeal();
        pads[0]!.press(A);
        await vi.advanceTimersByTimeAsync(8);
        guest.focusMoving();
        release();
        await advance(300);
        expect(pressedWith(PadButton.A)).toEqual([]);
        expect(sink.log.at(-1)).toBe("apply 2 0");
    });

    it("passes on a release still being sealed when focus starts moving", async () => {
        await play();
        pads[0]!.press(A);
        pads[0]!.press(B);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A | PadButton.B}`);
        const release = holdNextSeal();
        pads[0]!.press(A, false);
        await vi.advanceTimersByTimeAsync(8);
        guest.focusMoving();
        release();
        await advance(300);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.B}`);
    });

    it("does not hold a press the transport refused while focus moves", async () => {
        await play();
        const transport = call.transportOf(FakeCall.identityOf(bob))!;
        const original = transport.sendInput.bind(transport);
        let refuse = true;
        vi.spyOn(transport, "sendInput").mockImplementation(async (identity, payload) =>
            refuse ? false : original(identity, payload),
        );
        pads[0]!.press(A);
        await advance(30);
        refuse = false;
        guest.focusMoving();
        await advance(300);
        expect(pressedWith(PadButton.A)).toEqual([]);
    });

    it("asks to play when another button is pressed on a controller already in use", async () => {
        pads[0]!.press(A);
        const onPress = vi.fn();
        guest.watchForJoin(true, onPress);
        await advance(200);
        // Still holding A, then let go of it and press B between two looks.
        pads[0]!.press(B);
        await advance(60);
        expect(onPress).toHaveBeenCalledExactlyOnceWith(0);

        onPress.mockClear();
        pads[0]!.press(B, false);
        guest.watchForJoin(true, onPress);
        await advance(60);
        pads[0]!.press(A, false);
        pads[0]!.press(B);
        await advance(60);
        expect(onPress).toHaveBeenCalledExactlyOnceWith(0);
        guest.watchForJoin(false);
    });

    it("plays with the controller that asked", async () => {
        await play(1);
        pads[0]!.press(A);
        pads[1]!.press(B);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.B}`);
    });

    it("sends a change at once and repeats it, then only a heartbeat", async () => {
        await play();
        const sent = vi.spyOn(call.transportOf(FakeCall.identityOf(bob))!, "sendInput");
        pads[0]!.press(A);
        for (let poll = 0; poll < 4; poll++) await advance(8);
        // The change and its two repeats go out on consecutive polls.
        expect(sent.mock.calls.length).toBeGreaterThanOrEqual(3);
        sent.mockClear();
        for (let poll = 0; poll < (10 * HEARTBEAT_MS) / 8; poll++) await advance(8);
        expect(sent.mock.calls.length).toBeGreaterThanOrEqual(8);
        expect(sent.mock.calls.length).toBeLessThanOrEqual(11);
    });

    it("shows the host's stream with the least delay only while playing", async () => {
        const transport = call.transportOf(FakeCall.identityOf(bob))!;
        expect(transport.lowLatency.size).toBe(0);
        await play();
        expect([...transport.lowLatency]).toEqual([FakeCall.identityOf(alice)]);
        guest.leave();
        expect(transport.lowLatency.size).toBe(0);
    });

    it("stops showing the host's stream with the least delay when the host leaves the call", async () => {
        const transport = call.transportOf(FakeCall.identityOf(bob))!;
        await play();
        call.leave(alice);
        await advance(50);
        expect(guest.phase).toMatchObject({ kind: "ended" });
        expect(transport.lowLatency.size).toBe(0);
    });

    it("keeps sending while an earlier packet waits on the network", async () => {
        await play();
        const transport = call.transportOf(FakeCall.identityOf(bob))!;
        const original = transport.sendInput.bind(transport);
        // The media connection holds one packet for a long time, as LiveKit does while its data channel reopens.
        vi.spyOn(transport, "sendInput")
            .mockImplementationOnce(() => new Promise(() => {}))
            .mockImplementation(original);
        await advance(HEARTBEAT_MS + 10);
        pads[0]!.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
    });

    it("holds the controller at rest while the app has no focus, until it is let go", async () => {
        await play();
        pads[0]!.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        guest.setFocused(false);
        await advance(50);
        expect(sink.log.at(-1)).toBe("apply 2 0");
        // Back with the button still held: it does not reach the game until let go.
        guest.setFocused(true);
        await advance(100);
        expect(sink.log.at(-1)).toBe("apply 2 0");
        expect(guest.phase).toMatchObject({ kind: "playing", status: "waiting" });
        pads[0]!.press(A, false);
        await advance(50);
        pads[0]!.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
    });

    it("does not start the game on the rest it sends while unfocused", async () => {
        // The button that asked is still held, and the app is in the background when the host answers.
        pads[0]!.press(A);
        guest.setFocused(false);
        await play();
        await advance(100);
        guest.setFocused(true);
        await advance(100);
        expect(sink.log).not.toContain(`apply 2 ${PadButton.A}`);
        expect(guest.phase).toMatchObject({ kind: "playing", status: "waiting" });
        pads[0]!.press(A, false);
        await advance(50);
        pads[0]!.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
    });

    it("drops a press still being sealed when focus is lost", async () => {
        await play();
        const transport = call.transportOf(FakeCall.identityOf(bob))!;
        const sent: number[] = [];
        const original = transport.sendInput.bind(transport);
        vi.spyOn(transport, "sendInput").mockImplementation(async (identity, payload) => {
            sent.push(payload.byteLength);
            return original(identity, payload);
        });
        // Hold the next seal open: it carries the press.
        const channel = (guest as unknown as { playing: { channel: { sealPad: (p: unknown) => Promise<Uint8Array> } } })
            .playing.channel;
        const seal = channel.sealPad.bind(channel);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        vi.spyOn(channel, "sealPad").mockImplementationOnce(async (pad) => {
            const packet = await seal(pad);
            await gate;
            return packet;
        });
        pads[0]!.press(A);
        await vi.advanceTimersByTimeAsync(8);
        guest.setFocused(false);
        release();
        await advance(100);
        expect(sink.log).not.toContain(`apply 2 ${PadButton.A}`);
        expect(sink.log.at(-1)).toBe("apply 2 0");
    });

    it("sends the last resting state even while another packet is on its way", async () => {
        await play();
        pads[0]!.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        // The message saying the guest left is lost: only the resting state can release the button.
        const deliver = call.deliverControl.bind(call);
        vi.spyOn(call, "deliverControl").mockImplementation((from, to, body) => {
            if (body.op !== "leave") deliver(from, to, body);
        });
        // A heartbeat is still being sealed when the guest stops playing.
        const channel = (guest as unknown as { playing: { channel: { sealPad: (p: unknown) => Promise<Uint8Array> } } })
            .playing.channel;
        const seal = channel.sealPad.bind(channel);
        const gate = new Promise<void>(() => {});
        vi.spyOn(channel, "sealPad").mockImplementationOnce(async (pad) => {
            const packet = await seal(pad);
            await gate;
            return packet;
        });
        await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
        guest.leave();
        await settle();
        expect(sink.log.at(-1)).toBe("apply 2 0");
        expect(host.seats.list).toHaveLength(1);
    });

    it("releases the controller and says so when it is unplugged", async () => {
        await play();
        pads[0]!.press(A);
        await advance(50);
        pads[0] = null;
        await advance(50);
        expect(sink.log.at(-1)).toBe("apply 2 0");
        expect(guest.phase).toMatchObject({ kind: "playing", controllerConnected: false });
        pads[0] = new FakeGamepad();
        await advance(50);
        expect(guest.phase).toMatchObject({ kind: "playing", controllerConnected: true });
    });

    it("ends the game when the host leaves the call", async () => {
        await play();
        call.leave(alice);
        await advance(50);
        expect(guest.phase).toMatchObject({ kind: "ended", host: alice, reason: "host_left" });
        expect(guest.offers).toEqual([]);
    });

    it("gives up on a request the host never answers", async () => {
        // The host's device stops taking control messages.
        hostControl.removeAllListeners();
        await guest.request(alice);
        await settle();
        expect(guest.phase).toMatchObject({ kind: "requesting" });
        await advance(REQUEST_TIMEOUT_MS);
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "timeout" });
    });

    it("does not ask a host that stopped taking requests", async () => {
        host.setOpen(false);
        await settle();
        await guest.request(alice);
        expect(guest.phase).toEqual({ kind: "idle" });
    });

    it("ignores a grant for a request it did not make", async () => {
        await guest.request(alice);
        await settle();
        const control = call.join({ userId: "@mallory:example.org", deviceId: "MAL" }).control;
        await control.send(bob, {
            op: "grant",
            session: host.sessionId,
            request_id: (guest.phase as { requestId: string }).requestId,
            grant_id: "AAAAAAAAAAAAAAAAAAAAAA",
            secret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            seat: 2,
        });
        await settle();
        expect(guest.phase).toMatchObject({ kind: "requesting", host: alice });
    });

    describe("while the grant's keys are made", () => {
        /** Holds the guest's next key derivation open until the returned function is called. */
        function holdKeys(): () => void {
            const create = RemotePlayChannel.create.bind(RemotePlayChannel);
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            vi.spyOn(RemotePlayChannel, "create").mockImplementation(async (role, grantId, secret) => {
                const channel = await create(role, grantId, secret);
                if (role === "guest") await gate;
                return channel;
            });
            return release;
        }

        it("ends the game if the host takes the seat back", async () => {
            const release = holdKeys();
            await guest.request(alice);
            await settle();
            const seat = await host.allow(host.requests[0].requestId);
            await settle();
            host.remove(seat!.grantId);
            await settle();
            release();
            await advance(50);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "removed" });
        });

        it("hands the seat back if the request was cancelled", async () => {
            const release = holdKeys();
            await guest.request(alice);
            await settle();
            await host.allow(host.requests[0].requestId);
            await settle();
            guest.cancel();
            // Given back at once, not when the keys are ready: the app may be closing.
            await settle();
            expect(host.seats.list).toEqual([]);
            release();
            await advance(50);
            expect(guest.phase).toEqual({ kind: "idle" });
            expect(host.seats.list).toEqual([]);
        });
    });

    it("gives up when the host stops answering", async () => {
        await play();
        // The host's answers no longer arrive, though it is still in the call.
        call.dropInput = (from) => from === FakeCall.identityOf(alice);
        await advance(ACK_TIMEOUT_MS / 2);
        expect(guest.phase).toMatchObject({ kind: "playing", stalled: true });
        await advance(ACK_TIMEOUT_MS / 2 + 100);
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "unreachable" });
    });

    describe("when this device's call media drops", () => {
        it("waits for it, sending nothing, and plays on once it is back without asking again", async () => {
            await play();
            pads[0]!.press(A);
            await advance(50);
            expect(pressedWith(PadButton.A)).not.toEqual([]);
            const media = call.transportOf(FakeCall.identityOf(bob))!;
            const sent = vi.spyOn(media, "sendInput");
            media.setConnected(false);
            await settle();
            expect(guest.phase).toMatchObject({ kind: "playing", reconnecting: true });
            // Longer than a short blip, well within the host's patience.
            await advance(12_000);
            expect(guest.phase).toMatchObject({ kind: "playing", reconnecting: true });
            expect(sent).not.toHaveBeenCalled();
            expect(sink.log.at(-1)).toBe("apply 2 0");

            media.setConnected(true);
            await advance(50);
            expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
            expect(guest.phase).toMatchObject({ kind: "playing", reconnecting: false, stalled: false });
        });

        it("gives the seat back when it does not come back in time", async () => {
            await play();
            call.transportOf(FakeCall.identityOf(bob))!.setConnected(false);
            // The host heard nothing either, so it keeps the seat for its whole patience; so does this device.
            await advance(LOST_SEAT_MS - 1000);
            expect(guest.phase).toMatchObject({ kind: "playing", reconnecting: true });
            await advance(1100);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "unreachable" });
            await settle();
            expect(host.seats.list).toEqual([]);
        });

        it("follows a transport bound in its place, connected or not", async () => {
            await play();
            const media = call.transportOf(FakeCall.identityOf(bob))!;
            const down = new FakeTransport(call, FakeCall.identityOf(bob));
            down.connected = false;
            guest.setTransport(down);
            expect(guest.phase).toMatchObject({ kind: "playing", reconnecting: true });
            // The call engine hands over a transport that is already connected, with no change to report.
            guest.setTransport(media);
            expect(guest.phase).toMatchObject({ kind: "playing", reconnecting: false });
        });

        it("does not send a press sealed before it dropped, once it is back", async () => {
            await play();
            const release = holdNextSeal();
            pads[0]!.press(A);
            await vi.advanceTimersByTimeAsync(8);
            const media = call.transportOf(FakeCall.identityOf(bob))!;
            media.setConnected(false);
            await settle();
            // The button is let go while the media is down; the press was sealed before.
            pads[0]!.press(A, false);
            media.setConnected(true);
            await settle();
            release();
            await advance(100);
            expect(pressedWith(PadButton.A)).toEqual([]);
            expect(sink.log.at(-1)).toBe("apply 2 0");
        });

        it("does not send a press sealed before its media moved to a new room", async () => {
            await play();
            const release = holdNextSeal();
            pads[0]!.press(A);
            await vi.advanceTimersByTimeAsync(8);
            call.transportOf(FakeCall.identityOf(bob))!.deliver("reset", null, FakeCall.identityOf(bob));
            await settle();
            pads[0]!.press(A, false);
            release();
            await advance(100);
            expect(pressedWith(PadButton.A)).toEqual([]);
        });

        it("sends what is held now in place of a press it no longer sends", async () => {
            await play();
            const release = holdNextSeal();
            pads[0]!.press(A);
            await vi.advanceTimersByTimeAsync(8);
            call.transportOf(FakeCall.identityOf(bob))!.deliver("reset", null, FakeCall.identityOf(bob));
            await settle();
            release();
            await advance(30);
            expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        });

        it("does not count an answer opened before its media moved to a new room", async () => {
            await play();
            const channel = (guest as unknown as { playing: { channel: RemotePlayChannel } }).playing.channel;
            const open = channel.open.bind(channel);
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            vi.spyOn(channel, "open").mockImplementationOnce(async (payload) => {
                const opened = await open(payload);
                await gate;
                return opened;
            });
            // One answer is being opened; the host's later answers are lost.
            await advance(250);
            call.dropInput = (from) => from === FakeCall.identityOf(alice);
            await advance(2000);
            expect(guest.phase).toMatchObject({ kind: "playing", stalled: true });
            call.transportOf(FakeCall.identityOf(bob))!.deliver("reset", null, FakeCall.identityOf(bob));
            await settle();
            release();
            await advance(10);
            expect(guest.phase).toMatchObject({ kind: "playing", stalled: true });
        });

        it("waits for a host that comes back after this device did, while the host still keeps the seat", async () => {
            await play();
            const media = call.transportOf(FakeCall.identityOf(bob))!;
            const hostMedia = call.transportOf(FakeCall.identityOf(alice))!;
            media.setConnected(false);
            hostMedia.setConnected(false);
            await advance(24_000);
            media.setConnected(true);
            await advance(4000);
            expect(guest.phase).toMatchObject({ kind: "playing", stalled: true });
            hostMedia.setConnected(true);
            await advance(500);
            expect(guest.phase).toMatchObject({ kind: "playing", stalled: false });
            expect(host.seats.list).toHaveLength(1);
        });

        it("starts a game granted meanwhile as reconnecting", async () => {
            await guest.request(alice);
            await settle();
            call.transportOf(FakeCall.identityOf(bob))!.setConnected(false);
            await host.allow(host.requests[0].requestId);
            await advance(50);
            expect(guest.phase).toMatchObject({ kind: "playing", reconnecting: true });
        });
    });

    it("says when an offer expires, even if the host's last announcement was lost", async () => {
        expect(guest.offers).toHaveLength(1);
        // The host's media goes quiet without a word; nothing else changes here.
        call.transportOf(FakeCall.identityOf(alice))!.setConnected(false);
        const changed = vi.fn();
        guest.on(GuestEvent.Changed, changed);
        await advance(OFFER_EXPIRY_MS + 100);
        expect(guest.offers).toEqual([]);
        expect(changed).toHaveBeenCalled();
    });

    it("says nothing more about an offer that went with its host", async () => {
        expect(guest.offers).toHaveLength(1);
        // The host's media is gone, so no announcement brings the offer back.
        call.transportOf(FakeCall.identityOf(alice))!.setConnected(false);
        call.transportOf(FakeCall.identityOf(bob))!.deliver("left", null, FakeCall.identityOf(alice));
        await settle();
        expect(guest.offers).toEqual([]);
        const changed = vi.fn();
        guest.on(GuestEvent.Changed, changed);
        await advance(OFFER_EXPIRY_MS + 100);
        expect(changed).not.toHaveBeenCalled();
    });

    it("gives up on a host that stays silent however often this device's media comes back", async () => {
        await play();
        // The host's answers no longer arrive, though it is still in the call.
        call.dropInput = (from) => from === FakeCall.identityOf(alice);
        const media = call.transportOf(FakeCall.identityOf(bob))!;
        for (let i = 0; i < 12 && guest.phase.kind === "playing"; i++) {
            media.setConnected(false);
            await advance(2500);
            media.setConnected(true);
            await advance(2500);
        }
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "unreachable" });
    });

    it("plays on when the host's media comes back after a long drop", async () => {
        await play();
        pads[0]!.press(A);
        await advance(50);
        const hostMedia = call.transportOf(FakeCall.identityOf(alice))!;
        hostMedia.setConnected(false);
        await advance(15_000);
        expect(guest.phase).toMatchObject({ kind: "playing", stalled: true, reconnecting: false });
        expect(sink.log.at(-1)).toBe("apply 2 0");
        hostMedia.setConnected(true);
        await advance(100);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(guest.phase).toMatchObject({ kind: "playing", stalled: false });
    });

    it("asks to play on a controller plugged in with a button already down", async () => {
        pads = [null];
        const onPress = vi.fn();
        guest.watchForJoin(true, onPress);
        await advance(60);
        const late = new FakeGamepad();
        late.press(A);
        pads = [late];
        await advance(60);
        expect(onPress).toHaveBeenCalledExactlyOnceWith(0);
        guest.watchForJoin(false);
    });

    it("drops a press still being sealed when the controller is unplugged", async () => {
        await play();
        const release = holdNextSeal();
        pads[0]!.press(B);
        await vi.advanceTimersByTimeAsync(8);
        pads[0] = null;
        guest.checkControllers();
        release();
        await settle();
        expect(pressedWith(PadButton.B)).toEqual([]);
        await advance(50);
        expect(sink.log.at(-1)).toBe("apply 2 0");
    });

    it("drops a press still being sealed when it gives up on the host", async () => {
        await play();
        call.dropInput = (from) => from === FakeCall.identityOf(alice);
        // The message giving the seat back is slower than the media room, as it can be.
        const deliver = call.deliverControl.bind(call);
        vi.spyOn(call, "deliverControl").mockImplementation((from, to, body) => {
            if (body.op !== "leave") deliver(from, to, body);
        });
        await advance(ACK_TIMEOUT_MS - 100);
        const release = holdNextSeal();
        pads[0]!.press(B);
        await vi.advanceTimersByTimeAsync(200);
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "unreachable" });
        release();
        await settle();
        expect(pressedWith(PadButton.B)).toEqual([]);
    });

    describe("when a cancel and its grant cross", () => {
        /** Holds back grants on their way to the guest until the returned function is called. */
        function holdGrants(): () => void {
            const deliver = call.deliverControl.bind(call);
            const held: (() => void)[] = [];
            vi.spyOn(call, "deliverControl").mockImplementation((from, to, body) => {
                if (body.op === "grant") held.push(() => deliver(from, to, body));
                else deliver(from, to, body);
            });
            return () => held.splice(0).forEach((send) => send());
        }

        it("the host frees the seat when the cancel arrives", async () => {
            const deliverGrants = holdGrants();
            await guest.request(alice);
            await settle();
            await host.allow(host.requests[0].requestId);
            guest.cancel();
            await settle();
            expect(host.seats.list).toEqual([]);
            deliverGrants();
            await advance(50);
            expect(guest.phase).toEqual({ kind: "idle" });
        });

        it("does not start a game whose seat was taken back before its grant arrived", async () => {
            const deliverGrants = holdGrants();
            await guest.request(alice);
            await settle();
            await host.allow(host.requests[0].requestId);
            host.remove(host.seats.list[0].grantId);
            await settle();
            expect(guest.phase).toMatchObject({ kind: "requesting" });
            deliverGrants();
            await advance(50);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "removed" });
        });

        it("does not start a game whose keys are still being made when the guest stops waiting", async () => {
            const create = RemotePlayChannel.create.bind(RemotePlayChannel);
            let keysMade!: () => void;
            const gate = new Promise<void>((resolve) => (keysMade = resolve));
            vi.spyOn(RemotePlayChannel, "create").mockImplementation(async (role, ...rest) => {
                if (role === "guest") await gate;
                return create(role, ...rest);
            });
            await guest.request(alice);
            await settle();
            await advance(REQUEST_TIMEOUT_MS - 6000);
            await host.allow(host.requests[0].requestId);
            await settle();
            expect(host.seats.list).toHaveLength(1);
            await advance(6000);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "timeout" });
            keysMade();
            await settle();
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "timeout" });
            expect(host.seats.list).toEqual([]);
        });

        it("gives the seat back when its keys cannot be made", async () => {
            const create = RemotePlayChannel.create.bind(RemotePlayChannel);
            vi.spyOn(RemotePlayChannel, "create").mockImplementation(async (role, ...rest) => {
                if (role === "guest") throw new Error("no keys");
                return create(role, ...rest);
            });
            await guest.request(alice);
            await settle();
            await host.allow(host.requests[0].requestId);
            await settle();
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "unreachable" });
            expect(host.seats.list).toEqual([]);
        });

        it("the guest gives back a grant that arrives after it stopped waiting", async () => {
            const deliverGrants = holdGrants();
            const deliver = vi.mocked(call.deliverControl).getMockImplementation()!;
            // The cancel is lost on the way.
            vi.mocked(call.deliverControl).mockImplementation((from, to, body) => {
                if (body.op !== "cancel") deliver(from, to, body);
            });
            await guest.request(alice);
            await settle();
            // The host allows near the end of its card; the grant is slow and arrives after the guest stops waiting.
            await advance(REQUEST_TIMEOUT_MS - 6000);
            await host.allow(host.requests[0].requestId);
            await advance(6000);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "timeout" });
            expect(host.seats.list).toHaveLength(1);
            deliverGrants();
            await settle();
            expect(host.seats.list).toEqual([]);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "timeout" });
        });

        it("the guest gives the seat back when only the grant arrives", async () => {
            const deliverGrants = holdGrants();
            const deliver = vi.mocked(call.deliverControl).getMockImplementation()!;
            // The cancel is lost on the way.
            vi.mocked(call.deliverControl).mockImplementation((from, to, body) => {
                if (body.op !== "cancel") deliver(from, to, body);
            });
            await guest.request(alice);
            await settle();
            await host.allow(host.requests[0].requestId);
            guest.cancel();
            await settle();
            expect(host.seats.list).toHaveLength(1);
            deliverGrants();
            await settle();
            expect(host.seats.list).toEqual([]);
            expect(guest.phase).toEqual({ kind: "idle" });
        });
    });

    describe("when the call's media goes away", () => {
        it("ends the game, releasing the controller and giving the seat back", async () => {
            await play();
            pads[0]!.press(A);
            await advance(50);
            expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
            guest.setTransport(null);
            await settle();
            expect(sink.log.slice(-2)).toEqual(["apply 2 0", "close 2"]);
            expect(host.seats.list).toEqual([]);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "host_left" });
        });

        it("takes back a request whose grant's keys are being made", async () => {
            const create = RemotePlayChannel.create.bind(RemotePlayChannel);
            let release!: () => void;
            const gate = new Promise<void>((resolve) => (release = resolve));
            vi.spyOn(RemotePlayChannel, "create").mockImplementation(async (role, grantId, secret) => {
                const channel = await create(role, grantId, secret);
                if (role === "guest") await gate;
                return channel;
            });
            await guest.request(alice);
            await settle();
            await host.allow(host.requests[0].requestId);
            await settle();
            guest.setTransport(null);
            await settle();
            expect(host.seats.list).toEqual([]);
            release();
            await advance(50);
            expect(guest.phase).toEqual({ kind: "idle" });
        });
    });
});
