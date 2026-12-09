import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PacketKind, RemotePlayChannel } from "./RemotePlayChannel";
import { advance, FakeCall, FakeControl, FakeGamepad, RecordingSink, settle } from "./remote-play-mocks";
import { ACK_TIMEOUT_MS, RemotePlayGuest } from "./RemotePlayGuest";
import { HostEvent, REQUEST_TIMEOUT_MS, RemotePlayHost, type DeviceTrust } from "./RemotePlayHost";
import { DeskButton, hasKey, usageOfCode } from "./RemotePlayDesk";
import { PadButton } from "./RemotePlayPad";
import { defaultPermissions, type ControlBody } from "./RemotePlayProtocol";
import { LOST_SEAT_MS, sameDevice, type Device } from "./RemotePlaySeats";

const alice = { userId: "@alice:example.org", deviceId: "ALICE" };
const bob = { userId: "@bob:example.org", deviceId: "BOB" };
const carol = { userId: "@carol:example.org", deviceId: "CAROL" };

const A = 0;
const B = 1;

describe("RemotePlayHost", () => {
    let call: FakeCall;
    let sink: RecordingSink;
    let host: RemotePlayHost;
    let trust: Map<string, DeviceTrust>;
    /** While set, checking a device waits for it. */
    let trustGate: Promise<void> | undefined;
    const hostClipboard = { watch: vi.fn(), write: vi.fn(async () => true), notice: vi.fn() };

    function startGuest(
        device = bob,
        clipboard?: ConstructorParameters<typeof RemotePlayGuest>[0]["clipboard"],
    ): { guest: RemotePlayGuest; pad: FakeGamepad } {
        const { control, transport, routes, self } = call.join(device);
        const pad = new FakeGamepad();
        const guest = new RemotePlayGuest({
            control,
            routes,
            self,
            gamepads: () => [pad],
            now: () => Date.now(),
            clipboard,
        });
        guest.setTransport(transport);
        return { guest, pad };
    }

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        vi.clearAllMocks();
        call = new FakeCall();
        sink = new RecordingSink();
        trust = new Map();
        trustGate = undefined;
        const { control, transport, routes } = call.join(alice);
        host = new RemotePlayHost({
            control,
            routes,
            sink,
            trustOf: async (device) => {
                await trustGate;
                return trust.get(device.deviceId) ?? "signed";
            },
            allowsControl: true,
            clipboard: hostClipboard,
            now: () => Date.now(),
        });
        host.setTransport(transport);
        await settle();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        host.stop();
        vi.useRealTimers();
    });

    it("plays only after the host allows it, and only from rest", async () => {
        const { guest, pad } = startGuest();
        await settle();
        expect(guest.offers).toEqual([expect.objectContaining({ host: alice, open: true, seats: 4, players: [] })]);

        const requested = vi.fn();
        host.on(HostEvent.Requested, requested);
        await guest.request(alice);
        await settle();
        expect(guest.phase).toMatchObject({ kind: "requesting", host: alice });
        expect(requested).toHaveBeenCalledWith(expect.objectContaining({ from: bob, trust: "signed" }));
        // Nothing is granted, and no controller exists, until the host answers.
        await advance(1000);
        expect(call.lastTo(bob, "grant")).toBeUndefined();
        expect(sink.log).toEqual([]);

        // The button that asked to play is still held when the grant arrives.
        pad.press(A);
        await host.allow(host.requests[0].requestId);
        await advance(100);
        expect(guest.phase).toMatchObject({ kind: "playing", seat: 2, status: "waiting" });
        expect(sink.log).not.toContain(`apply 2 ${PadButton.A}`);

        pad.press(A, false);
        await advance(100);
        expect(sink.log).toEqual(["open 2", "apply 2 0"]);
        pad.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        await advance(400);
        expect(guest.phase).toMatchObject({ kind: "playing", status: "applying", stalled: false });
        if (guest.phase.kind === "playing") expect(guest.phase.roundTripMs).not.toBeNull();
        expect(host.seats.list).toEqual([expect.objectContaining({ seat: 2, holder: bob, phase: "active" })]);
        guest.dispose();
    });

    it("opens the requested DS4 and confirms the touchpad bit to the guest", async () => {
        const { guest, pad } = startGuest();
        const open = vi.spyOn(sink, "open");
        await settle();
        await guest.request(alice, 0, false, "dualshock4");
        await settle();
        expect(host.requests[0]).toMatchObject({ padType: "dualshock4" });
        await host.allow(host.requests[0].requestId);
        await advance(100);
        expect(open).toHaveBeenCalledOnce();
        expect(open).toHaveBeenCalledWith(2, "dualshock4");
        expect(call.lastTo(bob, "grant")).toMatchObject({ pad_type: "dualshock4" });
        pad.press(17);
        await advance(60);
        expect(sink.log).toContain(`apply 2 ${PadButton.Touchpad}`);
        guest.dispose();
    });

    it("sends rumble only to the holder of the seat over the call", async () => {
        const first = await playing(bob);
        const second = await playing(carol);
        const transport = call.transportOf(FakeCall.identityOf(alice))!;
        const sent = vi.spyOn(transport, "sendInput");
        host.controllerRumble(3, { strong: 64, weak: 128 });
        await advance(125);
        const rumble = sent.mock.calls.filter(([, packet]) => packet[1] === PacketKind.Rumble);
        expect(rumble.length).toBeGreaterThan(1);
        expect(rumble.length).toBeLessThanOrEqual(3);
        expect(rumble.map(([identity]) => identity)).toEqual(rumble.map(() => FakeCall.identityOf(carol)));
        expect(first.pad.vibrationActuator.playEffect).not.toHaveBeenCalled();
        expect(second.pad.vibrationActuator.playEffect).toHaveBeenCalled();
        host.remove(host.seats.list[1].grantId);
        sent.mockClear();
        await advance(150);
        expect(sent.mock.calls.every(([, packet]) => packet[1] !== PacketKind.Rumble)).toBe(true);
        first.guest.dispose();
        second.guest.dispose();
    });

    it("tells the guest no when the host declines, or never answers", async () => {
        const { guest } = startGuest();
        await settle();
        await guest.request(alice);
        await settle();
        await host.decline(host.requests[0].requestId);
        await settle();
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "declined" });

        guest.dismiss();
        await guest.request(alice);
        await settle();
        expect(host.requests).toHaveLength(1);
        await advance(REQUEST_TIMEOUT_MS);
        expect(host.requests).toEqual([]);
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "declined" });
        guest.dispose();
    });

    it("forgets a request the guest takes back", async () => {
        const { guest } = startGuest();
        await settle();
        await guest.request(alice);
        await settle();
        guest.cancel();
        await settle();
        expect(host.requests).toEqual([]);
        expect(guest.phase).toEqual({ kind: "idle" });
        guest.dispose();
    });

    it("refuses requests while closed, and declines waiting ones when it closes", async () => {
        const { guest } = startGuest();
        await settle();
        await guest.request(alice);
        await settle();
        host.setOpen(false);
        await settle();
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "closed" });
        expect(guest.offers[0].open).toBe(false);
        guest.dismiss();
        // A closed host is not asked at all.
        await guest.request(alice);
        expect(guest.phase).toEqual({ kind: "idle" });
        guest.dispose();
    });

    it("shows the host how far it can trust the device asking", async () => {
        trust.set("BOB", "unverified");
        const { guest } = startGuest();
        await settle();
        await guest.request(alice);
        await settle();
        expect(host.requests[0]).toMatchObject({ from: bob, trust: "unverified" });
        guest.dispose();
    });

    async function playing(device = bob): Promise<{ guest: RemotePlayGuest; pad: FakeGamepad }> {
        const started = startGuest(device);
        await settle();
        await started.guest.request(alice);
        await settle();
        await host.allow(host.requests.find((request) => request.from === device)!.requestId);
        // The keys are made, then the controller at rest starts the seat.
        await advance(50);
        await advance(50);
        started.pad.press(A);
        await advance(50);
        return started;
    }

    it("rests every controller at once when its own media drops, and lets the players go on when it is back", async () => {
        const { guest } = await playing();
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        const media = call.transportOf(FakeCall.identityOf(alice))!;
        media.setConnected(false);
        await settle();
        // Before the watchdog would have.
        expect(sink.log.at(-1)).toBe("apply 2 0");
        media.setConnected(true);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(host.seats.list).toHaveLength(1);
        guest.dispose();
    });

    it("takes no input while its own media is down, even input still queued for it", async () => {
        const { guest, pad } = await playing();
        const sent = vi.spyOn(call.transportOf(FakeCall.identityOf(bob))!, "sendInput");
        // Bob's next press is held up on its way.
        call.dropInput = (from) => from === FakeCall.identityOf(bob);
        pad.press(B);
        await advance(20);
        call.dropInput = undefined;
        const held = sent.mock.calls.at(-1)![1];
        const media = call.transportOf(FakeCall.identityOf(alice))!;
        media.setConnected(false);
        await settle();
        expect(sink.log.at(-1)).toBe("apply 2 0");
        media.deliver("input", held, FakeCall.identityOf(bob));
        await settle();
        expect(sink.log.at(-1)).toBe("apply 2 0");
        expect(sink.log.some((line) => line.startsWith("apply 2 ") && Number(line.slice(8)) & PadButton.B)).toBe(false);
        guest.dispose();
    });

    it("releases the controller at once when the host removes a player", async () => {
        const { guest } = await playing();
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        host.remove(host.seats.list[0].grantId);
        expect(sink.log.slice(-2)).toEqual(["apply 2 0", "close 2"]);
        await settle();
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "removed" });
        guest.dispose();
    });

    it("pauses every player and tells them", async () => {
        const { guest } = await playing();
        host.setPaused(true);
        expect(sink.log.at(-1)).toBe("apply 2 0");
        await advance(400);
        expect(guest.phase).toMatchObject({ kind: "playing", status: "paused" });
        expect(sink.log.at(-1)).toBe("apply 2 0");
        host.setPaused(false);
        await advance(400);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        guest.dispose();
    });

    it("frees the seat when the guest leaves, releasing the controller first", async () => {
        const { guest } = await playing();
        guest.leave();
        await settle();
        expect(host.seats.list).toEqual([]);
        expect(sink.log.slice(-2)).toEqual(["apply 2 0", "close 2"]);
        expect(guest.phase).toEqual({ kind: "idle" });
        guest.dispose();
    });

    it("ends a seat when its guest leaves the call", async () => {
        const { guest } = await playing();
        call.leave(bob);
        await advance(100);
        expect(host.seats.list).toEqual([]);
        expect(sink.log.at(-1)).toBe("close 2");
        guest.dispose();
    });

    it("releases stale input at once; a guest the host stops answering gives its seat back", async () => {
        const { guest } = await playing();
        call.dropInput = (from) => from === FakeCall.identityOf(bob);
        await advance(300);
        // Stale input is released quickly, and the guest sees the host stopped answering.
        expect(sink.log.at(-1)).toBe("apply 2 0");
        await advance(1500);
        expect(guest.phase).toMatchObject({ kind: "playing", stalled: true });
        await advance(ACK_TIMEOUT_MS);
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "unreachable" });
        expect(host.seats.list).toEqual([]);
        guest.dispose();
    });

    it("gives up a seat whose guest went silent, and tells the guest", async () => {
        const { guest } = await playing();
        // Neither the guest's packets nor its messages arrive any more.
        call.dropInput = (from) => from === FakeCall.identityOf(bob);
        const deliver = call.deliverControl.bind(call);
        vi.spyOn(call, "deliverControl").mockImplementation((from, to, body) => {
            if (!sameDevice(from, bob)) deliver(from, to, body);
        });
        await advance(LOST_SEAT_MS);
        expect(host.seats.list).toEqual([]);
        expect(call.lastTo(bob, "revoke")).toMatchObject({ reason: "lost" });
        guest.dispose();
    });

    it("seats several players and refuses one too many", async () => {
        host.setCapacity(3);
        const first = await playing(bob);
        const second = await playing(carol);
        expect(host.seats.list.map((seat) => [seat.seat, seat.holder.deviceId])).toEqual([
            [2, "BOB"],
            [3, "CAROL"],
        ]);
        const dave = { userId: "@dave:example.org", deviceId: "DAVE" };
        const third = startGuest(dave);
        await settle();
        expect(third.guest.offers[0].players).toHaveLength(2);
        await third.guest.request(alice);
        await settle();
        expect(third.guest.phase).toMatchObject({ kind: "ended", reason: "full" });
        for (const { guest } of [first, second, third]) guest.dispose();
    });

    it("releases everything and tells everyone when hosting stops", async () => {
        const { guest } = await playing();
        const waiting = startGuest(carol);
        await settle();
        await waiting.guest.request(alice);
        await settle();

        host.stop();
        expect(sink.log.slice(-2)).toEqual(["apply 2 0", "close 2"]);
        await settle();
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "stopped" });
        expect(waiting.guest.phase).toMatchObject({ kind: "ended", reason: "closed" });
        // Input still arriving afterwards drives nothing.
        await advance(200);
        expect(sink.log.at(-1)).toBe("close 2");
        guest.dispose();
        waiting.guest.dispose();
    });

    it("ignores control messages from another share", async () => {
        const { control } = call.join(bob);
        await control.send(alice, { op: "request", session: "someOtherSession", request_id: "request0001" });
        await settle();
        expect(host.requests).toEqual([]);
    });

    describe("while a requesting device is checked", () => {
        let release: () => void;
        beforeEach(() => {
            trustGate = new Promise((resolve) => (release = resolve));
        });

        it("drops a request cancelled meanwhile", async () => {
            const { guest } = startGuest();
            await settle();
            const requested = vi.fn();
            host.on(HostEvent.Requested, requested);
            await guest.request(alice);
            await settle();
            guest.cancel();
            await settle();
            release();
            await settle();
            expect(host.requests).toEqual([]);
            expect(requested).not.toHaveBeenCalled();
            guest.dispose();
        });

        it("refuses a request once the host stopped taking them", async () => {
            const { guest } = startGuest();
            await settle();
            await guest.request(alice);
            await settle();
            host.setOpen(false);
            release();
            await settle();
            expect(host.requests).toEqual([]);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "closed" });
            guest.dispose();
        });

        it("refuses a request when requests close, even if they reopen before the check ends", async () => {
            const { guest } = startGuest();
            await settle();
            await guest.request(alice);
            await settle();
            host.setOpen(false);
            host.setOpen(true);
            release();
            await settle();
            expect(host.requests).toEqual([]);
            expect(guest.phase).toMatchObject({ kind: "ended", reason: "closed" });
            guest.dispose();
        });

        it("refuses a request once every seat is taken", async () => {
            host.setCapacity(2);
            const first = startGuest();
            const second = startGuest(carol);
            await settle();
            // Bob's request is already waiting for the host when Carol asks.
            const gate = trustGate;
            trustGate = undefined;
            await first.guest.request(alice);
            await settle();
            trustGate = gate;
            await second.guest.request(alice);
            await settle();
            // The host lets Bob in, taking the last seat, while Carol's device is checked.
            await host.allow(host.requests[0].requestId);
            release();
            await settle();
            expect(host.requests).toEqual([]);
            expect(second.guest.phase).toMatchObject({ kind: "ended", reason: "full" });
            first.guest.dispose();
            second.guest.dispose();
        });
    });

    it("ignores a request whose cancel overtook it", async () => {
        call.join(bob);
        call.deliverControl(bob, alice, { op: "cancel", session: host.sessionId, request_id: "earlyRequest1" });
        call.deliverControl(bob, alice, { op: "request", session: host.sessionId, request_id: "earlyRequest1" });
        await settle();
        expect(host.requests).toEqual([]);
    });

    it("does not seat a guest who cancelled while the seat's keys were made", async () => {
        const { guest } = startGuest();
        await settle();
        await guest.request(alice);
        await settle();
        const create = RemotePlayChannel.create.bind(RemotePlayChannel);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        vi.spyOn(RemotePlayChannel, "create").mockImplementationOnce(async (role, grantId, secret) => {
            const channel = await create(role, grantId, secret);
            await gate;
            return channel;
        });
        const allowed = host.allow(host.requests[0].requestId);
        await settle();
        guest.cancel();
        await settle();
        release();
        expect(await allowed).toBeNull();
        expect(host.seats.list).toEqual([]);
        expect(call.lastTo(bob, "grant")).toBeUndefined();
        guest.dispose();
    });

    it("frees the seat as soon as a cancel arrives while the grant is still being sent", async () => {
        const { guest } = startGuest();
        await settle();
        await guest.request(alice);
        await settle();
        const send = FakeControl.prototype.send;
        let delivered!: () => void;
        vi.spyOn(FakeControl.prototype, "send").mockImplementation(async function (
            this: FakeControl,
            to: Device,
            body: ControlBody,
        ) {
            // The grant is slow to go out, as an encrypted to-device message can be.
            if (body.op === "grant") await new Promise<void>((resolve) => (delivered = resolve));
            return send.call(this, to, body);
        });
        const allowed = host.allow(host.requests[0].requestId);
        await settle();
        expect(host.seats.list).toHaveLength(1);
        guest.cancel();
        await settle();
        expect(host.seats.list).toEqual([]);
        delivered();
        expect(await allowed).toBeNull();
        expect(host.seats.list).toEqual([]);
        guest.dispose();
    });

    it.each([
        ["its sender leaves the media room", "left" as const],
        ["the host's media room is replaced", "reset" as const],
    ])("does not apply a packet still being decrypted when %s", async (_case, kind) => {
        const { guest, pad } = await playing();
        const open = RemotePlayChannel.prototype.open;
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        vi.spyOn(RemotePlayChannel.prototype, "open").mockImplementationOnce(async function (
            this: RemotePlayChannel,
            packet: Uint8Array,
        ) {
            const opened = await open.call(this, packet);
            await gate;
            return opened;
        });
        pad.press(B);
        await vi.advanceTimersByTimeAsync(8);
        await settle();
        // Bob's media connection drops while his membership stays, or the host moves to a new media room.
        call.transportOf(FakeCall.identityOf(alice))!.deliver(kind, null, FakeCall.identityOf(bob));
        await settle();
        release();
        await settle();
        expect(sink.log.filter((line) => line.startsWith("apply 2 ") && Number(line.slice(8)) & PadButton.B)).toEqual(
            [],
        );
        guest.dispose();
    });

    it("sends only the granted inputs and keeps the guest watching after taking back the controller", async () => {
        const { guest, pad } = await playing();
        const { grantId } = host.seats.list[0];
        const packets = vi.spyOn(RemotePlayChannel.prototype, "sealPad");
        const desk = vi.spyOn(RemotePlayChannel.prototype, "sealDesk");
        const heartbeat = vi.spyOn(RemotePlayChannel.prototype, "sealHeartbeat");
        host.changePermissions(grantId, { controller: false, mouse: true });
        await advance(160);
        guest.setCaptured(true);
        await advance(60);
        desk.mockClear();
        packets.mockClear();
        guest.deskKey(usageOfCode("KeyW")!, true);
        expect(desk).not.toHaveBeenCalled();
        guest.deskButton(DeskButton.Left, true);
        expect(desk).toHaveBeenCalledWith(
            expect.objectContaining({
                state: expect.objectContaining({ buttons: DeskButton.Left, keys: new Uint8Array(32) }),
            }),
        );
        pad.press(B);
        await advance(1200);
        expect(packets).not.toHaveBeenCalled();
        expect(heartbeat).toHaveBeenCalled();
        expect(guest.phase).toMatchObject({
            kind: "playing",
            stalled: false,
            permissions: { mouse: true, keyboard: false },
        });

        // An older message arriving through the slower route cannot restore a withdrawn permission.
        host.changePermissions(grantId, { mouse: false, keyboard: true });
        call.deliverControl(alice, bob, {
            op: "permissions",
            session: host.sessionId,
            grant_id: grantId,
            revision: 1,
            permissions: { ...defaultPermissions(), mouse: true },
        });
        await advance(100);
        desk.mockClear();
        guest.deskButton(DeskButton.Left, true);
        guest.deskMove(12, 4);
        guest.deskWheel(30, 0);
        expect(desk).not.toHaveBeenCalled();
        guest.deskKey(usageOfCode("KeyW")!, true);
        expect(desk).toHaveBeenCalledWith(
            expect.objectContaining({
                state: expect.objectContaining({ buttons: 0, x: 0, y: 0, wheel: 0 }),
            }),
        );
        expect(guest.phase).toMatchObject({
            kind: "playing",
            permissions: { controller: false, mouse: false, keyboard: true },
        });
        guest.dispose();
    });

    it("shares clipboard only with opted-in devices and does not send received text back", async () => {
        let text = "already there";
        const clipboard = {
            access: vi.fn(),
            read: vi.fn(async () => ({ text })),
            write: vi.fn((_id: string, value: string) => {
                text = value;
                return true;
            }),
            notice: vi.fn(),
        };
        const { guest } = startGuest(bob, clipboard);
        const other = startGuest(carol);
        await settle();
        await guest.request(alice);
        await settle();
        const { grantId } = (await host.allow(host.requests[0].requestId))!;
        await other.guest.request(alice);
        await settle();
        await host.allow(host.requests[0].requestId);
        await advance(80);

        guest.setClipboardEnabled(true);
        await guest.readClipboard();
        host.shareClipboard(grantId, { text: "private" });
        expect(hostClipboard.watch).not.toHaveBeenCalled();
        expect(clipboard.read).not.toHaveBeenCalled();
        expect(call.lastTo(bob, "clipboard")).toBeUndefined();

        host.changePermissions(grantId, { clipboard: true });
        await settle();
        host.shareClipboard(grantId, { text: "before guest agreed" });
        expect(call.lastTo(carol, "clipboard")).toBeUndefined();
        expect(clipboard.write).not.toHaveBeenCalled();
        expect(hostClipboard.watch).toHaveBeenCalledWith(grantId, true);
        guest.setClipboardEnabled(true);
        await settle();
        expect(call.lastTo(alice, "clipboard")).toBeUndefined();

        host.shareClipboard(grantId, { text: "from host" });
        await settle();
        expect(clipboard.write).toHaveBeenCalledWith(grantId, "from host");
        expect(clipboard.notice).toHaveBeenCalledWith("received");
        await guest.readClipboard();
        expect(hostClipboard.write).not.toHaveBeenCalled();

        text = "é".repeat(8193);
        await guest.readClipboard();
        expect(clipboard.notice).toHaveBeenLastCalledWith("too_large");
        expect(hostClipboard.write).not.toHaveBeenCalled();
        host.shareClipboard(grantId, { tooLarge: true });
        expect(hostClipboard.notice).toHaveBeenLastCalledWith("too_large");

        text = "from guest";
        await guest.readClipboard();
        expect(hostClipboard.write).toHaveBeenCalledExactlyOnceWith(grantId, "from guest");
        const sent = call.lastTo(alice, "clipboard");
        if (sent?.op !== "clipboard") throw new Error("The guest did not send clipboard text");
        call.deliverControl(bob, alice, sent);
        call.deliverControl(carol, alice, { ...sent, text: "from wrong device" });
        expect(hostClipboard.write).toHaveBeenCalledOnce();

        const pendingRead = Promise.withResolvers<{ text: string }>();
        clipboard.read.mockReturnValueOnce(pendingRead.promise);
        const reading = guest.readClipboard();
        host.changePermissions(grantId, { clipboard: false });
        call.deliverControl(bob, alice, {
            op: "clipboard",
            session: host.sessionId,
            grant_id: grantId,
            revision: 1,
            sequence: 2,
            text: "delayed",
        });
        await settle();
        expect(hostClipboard.watch).toHaveBeenLastCalledWith(grantId, false);
        expect(hostClipboard.write).toHaveBeenCalledOnce();
        expect(clipboard.access).toHaveBeenLastCalledWith(grantId, false);
        pendingRead.resolve({ text: "copied during withdrawal" });
        await reading;
        expect(hostClipboard.write).toHaveBeenCalledOnce();
        expect(call.sent.some(({ body }) => body.op === "clipboard" && body.text === "copied during withdrawal")).toBe(
            false,
        );
        guest.dispose();
        other.guest.dispose();
    });

    describe("control of the keyboard and mouse", () => {
        const W = usageOfCode("KeyW")!;

        async function askForControl(device = bob): Promise<RemotePlayGuest> {
            const { guest } = startGuest(device);
            await settle();
            expect(guest.offers[0].control).toBe(true);
            await guest.request(alice, 0, true);
            await settle();
            return guest;
        }

        it("gives it only when the host allows control, and types only once captured", async () => {
            const guest = await askForControl();
            expect(host.requests[0]).toMatchObject({ control: true, trust: "signed" });
            expect(host.canGrantControl(host.requests[0].requestId)).toBe(true);
            await host.allow(host.requests[0].requestId, true);
            await advance(100);
            expect(guest.phase).toMatchObject({ kind: "playing", control: true, captured: false });

            // Not captured: keys stay on this device.
            guest.deskKey(W, true);
            await advance(100);
            expect(sink.log).not.toContain("open desk");

            guest.deskKey(W, false);
            guest.setCaptured(true);
            await advance(100);
            expect(sink.log).toContain("open desk");
            guest.deskKey(W, true);
            guest.deskMove(12, -3);
            guest.deskButton(DeskButton.Left, true);
            await advance(50);
            const last = sink.frames.at(-1)!;
            expect(hasKey(last.keys, W)).toBe(true);
            expect(last.buttons).toBe(DeskButton.Left);
            expect(sink.frames.reduce((sum, frame) => sum + frame.dx, 0)).toBe(12);
            expect(host.seats.controlHolder).toMatchObject({ holder: bob, control: "active" });

            // Letting go of the keyboard and mouse lets go of everything on the host at once.
            guest.setCaptured(false);
            await advance(30);
            expect(sink.frames.at(-1)).toMatchObject({ buttons: 0 });
            expect(hasKey(sink.frames.at(-1)!.keys, W)).toBe(false);
            guest.dispose();
        });

        it("caches cursor shapes over Olm and recovers a missed visibility update", async () => {
            const guest = await askForControl();
            await host.allow(host.requests[0].requestId, true);
            await advance(70);
            const shape = {
                hash: "a".repeat(64),
                png: "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAATklEQVR4nK3RQQoAIAhE0bn/pSdaCFEqjvahnT4CAYAYxinC3QSh1UV41kF4pyIPoCIuoCAhUEVSoIJ4w9GLARtqXeFa0K+Q/KjdH6QCLMaR2Sez4kx0AAAAAElFTkSuQmCC",
                x: 2,
                y: 3,
            };
            host.updateCursor({ status: "visible", shape });
            await settle();
            expect(guest.phase).toMatchObject({ cursor: { status: "visible", shape } });
            call.dropControl = (message) => message.op === "cursor";
            host.updateCursor({ status: "hidden" });
            await settle();
            expect(guest.phase).toMatchObject({ cursor: { status: "visible" } });
            call.dropControl = undefined;
            await advance(1050);
            expect(guest.phase).toMatchObject({ cursor: { status: "hidden" } });
            host.updateCursor({ status: "visible", shape });
            await settle();
            expect(guest.phase).toMatchObject({ cursor: { status: "visible", shape } });
            const sent = call.lastTo(bob, "cursor");
            expect(sent).toMatchObject({ cursor: { status: "visible", hash: shape.hash } });
            expect(sent).not.toHaveProperty("cursor.shape.png");
            await advance(1050);
            expect(call.lastTo(bob, "cursor")).not.toBe(sent);
            guest.dispose();
        });

        it("delivers absolute movement without treating it as a relative delta", async () => {
            const guest = await askForControl();
            await host.allow(host.requests[0].requestId, true);
            await advance(100);
            guest.setCaptured(true);
            guest.deskPoint({ x: 9600, y: 4800 });
            await advance(50);
            expect(sink.frames.at(-1)).toMatchObject({ absolute: { x: 9600, y: 4800 }, dx: 0, dy: 0 });
            guest.deskMove(3, -4);
            await advance(50);
            expect(sink.frames.at(-1)).toMatchObject({ dx: 3, dy: -4 });
            expect(sink.frames.at(-1)?.absolute).toBeUndefined();
            guest.dispose();
        });

        it("lets go of every key when this device loses focus", async () => {
            const guest = await askForControl();
            await host.allow(host.requests[0].requestId, true);
            await advance(100);
            guest.setCaptured(true);
            await advance(60);
            guest.deskKey(W, true);
            await advance(20);
            expect(hasKey(sink.frames.at(-1)!.keys, W)).toBe(true);
            guest.setFocused(false);
            await advance(20);
            expect(hasKey(sink.frames.at(-1)!.keys, W)).toBe(false);
            expect(guest.phase).toMatchObject({ captured: false });
            // Keys pressed while away go nowhere.
            guest.deskKey(W, true);
            await advance(100);
            expect(hasKey(sink.frames.at(-1)!.keys, W)).toBe(false);
            guest.dispose();
        });

        it("never gives it to a device nobody vouches for", async () => {
            trust.set(bob.deviceId, "unverified");
            const guest = await askForControl();
            const requestId = host.requests[0].requestId;
            expect(host.canGrantControl(requestId)).toBe(false);
            await host.allow(requestId, true);
            await advance(100);
            expect(call.lastTo(bob, "grant")).toMatchObject({ control: false });
            expect(guest.phase).toMatchObject({ kind: "playing", control: false });
            expect(host.seats.controlHolder).toBeUndefined();
            guest.dispose();
        });

        it("gives a controller only when the host lets them play without control", async () => {
            const guest = await askForControl();
            await host.allow(host.requests[0].requestId);
            await advance(100);
            expect(guest.phase).toMatchObject({ kind: "playing", control: false });
            guest.dispose();
        });

        it("offers control to one guest at a time", async () => {
            const bobGuest = await askForControl();
            await host.allow(host.requests[0].requestId, true);
            await advance(5000);
            const { guest: carolGuest } = startGuest(carol);
            await advance(5000);
            expect(carolGuest.offers[0].control).toBe(false);
            // Asking anyway, past an old announcement, still gets no control.
            expect(host.controlOffered).toBe(false);
            bobGuest.dispose();
            carolGuest.dispose();
        });

        it("releases both native grants when the host takes back control and keeps the seat", async () => {
            const guest = await askForControl();
            await host.allow(host.requests[0].requestId, true);
            await advance(100);
            guest.setCaptured(true);
            await advance(100);
            host.reclaimControl();
            expect(sink.log.slice(-2)).toEqual(["desk 0 0,0", "close desk"]);
            await settle();
            expect(guest.phase).toMatchObject({ kind: "playing", control: false, permissions: defaultPermissions() });
            expect(host.controlOffered).toBe(true);
            guest.dispose();
        });
    });
});
