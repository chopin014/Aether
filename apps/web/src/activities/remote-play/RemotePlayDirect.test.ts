import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { advance, FakeCall, FakeGamepad, RecordingSink, settle } from "./remote-play-mocks";
import {
    FAKE_PICTURE,
    FAKE_SOUND,
    FAKE_STATS,
    fakeDirect,
    FakeGuestStream,
    FakeHostStream,
} from "./remote-play-stream-mocks";
import { PacketKind } from "./RemotePlayChannel";
import { GuestEvent, RemotePlayGuest } from "./RemotePlayGuest";
import { FOLLOW_MS, REOPEN_MS, RESTART_MS, RemotePlayHost } from "./RemotePlayHost";
import { PadButton } from "./RemotePlayPad";
import { DEFAULT_STREAM_SETTINGS, type StreamSettings } from "./RemotePlayStream";
import type { Device } from "./RemotePlaySeats";

vi.mock("./RemotePlayStream", async (importOriginal) => {
    const { FakeHostStream, FakeGuestStream } = await import("./remote-play-stream-mocks");
    return {
        ...(await importOriginal<typeof import("./RemotePlayStream")>()),
        HostStream: FakeHostStream,
        GuestStream: FakeGuestStream,
    };
});

const alice = { userId: "@alice:example.org", deviceId: "ALICE" };
const bob = { userId: "@bob:example.org", deviceId: "BOB" };
const carol = { userId: "@carol:example.org", deviceId: "CAROL" };

const A = 0;
const VIDEO = { kind: "video", readyState: "live" } as MediaStreamTrack;
const AUDIO = { kind: "audio", readyState: "live" } as MediaStreamTrack;
const OPTIONS = { iceServers: [] };

describe("direct game connections", () => {
    let call: FakeCall;
    let sink: RecordingSink;
    let host: RemotePlayHost;
    let tracks: MediaStreamTrack[];
    let settings: StreamSettings;

    function startGuest(device: Device = bob, direct = true) {
        const { control, transport, routes, self } = call.join(device);
        const pad = new FakeGamepad();
        const guest = new RemotePlayGuest({
            control,
            routes,
            self,
            gamepads: () => [pad],
            now: () => Date.now(),
            streamOptions: direct ? () => OPTIONS : undefined,
        });
        guest.setTransport(transport);
        return { guest, pad, transport, control };
    }

    /** Asks to play and lets the host allow it; resolves once playing, with the controller at rest. */
    async function play(guest: RemotePlayGuest): Promise<string> {
        await settle();
        await guest.request(alice);
        await settle();
        const seat = await host.allow(host.requests[0].requestId);
        await advance(100);
        expect(guest.phase).toMatchObject({ kind: "playing" });
        return seat!.grantId;
    }

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
        fakeDirect.reset();
        call = new FakeCall();
        sink = new RecordingSink();
        tracks = [VIDEO];
        const { control, transport, routes } = call.join(alice);
        settings = DEFAULT_STREAM_SETTINGS;
        host = new RemotePlayHost({
            control,
            routes,
            sink,
            trustOf: async () => "signed",
            allowsControl: true,
            stream: { tracks: () => tracks, options: () => OPTIONS, settings: () => settings },
            now: () => Date.now(),
        });
        host.setTransport(transport);
        await settle();
    });

    afterEach(() => {
        host.stop();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("sends and caches cursor shapes on the direct reliable channel", async () => {
        const { guest } = startGuest();
        await settle();
        await guest.request(alice, 0, true);
        await settle();
        await host.allow(host.requests[0].requestId, true);
        await advance(100);
        const shape = {
            hash: "b".repeat(64),
            png: "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAATklEQVR4nK3RQQoAIAhE0bn/pSdaCFEqjvahnT4CAYAYxinC3QSh1UV41kF4pyIPoCIuoCAhUEVSoIJ4w9GLARtqXeFa0K+Q/KjdH6QCLMaR2Sez4kx0AAAAAElFTkSuQmCC",
            x: 4,
            y: 5,
        };
        host.updateCursor({ status: "visible", shape });
        await settle();
        expect(guest.phase).toMatchObject({ cursor: { status: "visible", shape } });
        expect(call.lastTo(bob, "cursor")).toBeUndefined();
        const stream = [...fakeDirect.hosts.values()][0];
        const first = stream.cursorUpdates[0];
        await advance(1050);
        expect(stream.cursorUpdates.at(-1)).not.toContain("png");
        host.updateCursor({ status: "hidden" });
        await settle();
        stream.peer?.emit("cursor", first);
        expect(guest.phase).toMatchObject({ cursor: { status: "hidden" } });
        guest.dispose();
    });

    it("sends the game straight to a granted player, and takes its input and answers that way", async () => {
        const { guest, pad, transport } = startGuest();
        const throughCall = vi.spyOn(transport, "sendInput");
        const grantId = await play(guest);

        expect(call.lastTo(bob, "stream")).toMatchObject({ op: "stream", grant_id: grantId, sdp_type: "offer" });
        expect(call.lastTo(alice, "stream")).toMatchObject({ op: "stream", grant_id: grantId, sdp_type: "answer" });
        expect(host.isDirect(grantId)).toBe(true);
        expect(host.directStats(grantId)).toBe(FAKE_STATS);
        expect(guest.directPicture).toBe(FAKE_PICTURE);
        expect(guest.directStats).toBe(FAKE_STATS);
        // The call stops sending its copy of the picture meanwhile.
        expect([...transport.quiet]).toEqual([FakeCall.identityOf(alice)]);
        expect([...fakeDirect.hosts.values()][0].tracks).toEqual([VIDEO]);
        // Without a sound to send, the call keeps carrying the share's sound.
        expect(guest.directSound).toBeNull();
        expect(transport.quietSound.size).toBe(0);

        throughCall.mockClear();
        pad.press(A);
        await advance(100);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(throughCall).not.toHaveBeenCalled();
        const [hostEnd] = fakeDirect.hosts.values();
        const [guestEnd] = fakeDirect.guests.values();
        expect(guestEnd.sent.length).toBeGreaterThan(0);
        expect(hostEnd.sent.length).toBeGreaterThan(0);
        expect(guest.phase).toMatchObject({ kind: "playing", status: "applying" });
        if (guest.phase.kind === "playing") expect(guest.phase.roundTripMs).not.toBeNull();
        guest.dispose();
    });

    it("sends rumble directly and resumes through the call if that connection closes", async () => {
        const { guest, pad } = startGuest();
        await play(guest);
        const transport = call.transportOf(FakeCall.identityOf(alice))!;
        const sent = vi.spyOn(transport, "sendInput");
        const [link] = fakeDirect.hosts.values();
        host.controllerRumble(2, { strong: 255, weak: 0 });
        await advance(70);
        expect(link.sent.some((packet) => packet[1] === PacketKind.Rumble)).toBe(true);
        expect(sent.mock.calls.every(([, packet]) => packet[1] !== PacketKind.Rumble)).toBe(true);
        expect(pad.vibrationActuator.playEffect).toHaveBeenCalled();

        [...fakeDirect.guests.values()][0].close();
        await advance(70);
        expect(pad.vibrationActuator.reset).toHaveBeenCalled();
        expect(sent.mock.calls.some(([, packet]) => packet[1] === PacketKind.Rumble)).toBe(true);
        guest.dispose();
    });

    it("sends the game's sound straight too, and the call stops sending its own while it does", async () => {
        tracks = [VIDEO, AUDIO];
        const { guest, transport } = startGuest();
        await play(guest);
        expect([...fakeDirect.hosts.values()][0].tracks).toEqual([VIDEO, AUDIO]);
        expect(guest.directSound).toBe(FAKE_SOUND);
        expect([...transport.quietSound]).toEqual([FakeCall.identityOf(alice)]);

        // The call's sound comes back the moment the direct connection drops.
        [...fakeDirect.guests.values()][0].close();
        await settle();
        expect(guest.directSound).toBeNull();
        expect(transport.quietSound.size).toBe(0);
        expect(transport.quiet.size).toBe(0);
        guest.dispose();
    });

    it("keeps the game going through the call when no direct connection can be made", async () => {
        fakeDirect.reachable = false;
        const { guest, pad, transport } = startGuest();
        const throughCall = vi.spyOn(transport, "sendInput");
        const grantId = await play(guest);
        expect(host.isDirect(grantId)).toBe(false);
        expect(host.directStats(grantId)).toBeNull();
        expect(guest.directPicture).toBeNull();
        expect(guest.directStats).toBeNull();
        expect(transport.quiet.size).toBe(0);

        pad.press(A);
        await advance(100);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(throughCall).toHaveBeenCalled();
        guest.dispose();
    });

    it("falls back to the call at once when the direct connection drops mid-game", async () => {
        const { guest, pad, transport } = startGuest();
        const grantId = await play(guest);
        expect(host.isDirect(grantId)).toBe(true);
        const changed = vi.fn();
        guest.on(GuestEvent.Changed, changed);

        [...fakeDirect.guests.values()][0].close();
        await settle();
        expect(host.isDirect(grantId)).toBe(false);
        expect(guest.directPicture).toBeNull();
        expect(changed).toHaveBeenCalled();
        // The call's copy comes back at once.
        expect(transport.quiet.size).toBe(0);

        const throughCall = vi.spyOn(transport, "sendInput");
        pad.press(A);
        await advance(100);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(throughCall).toHaveBeenCalled();
        expect(guest.phase).toMatchObject({ kind: "playing", status: "applying" });
        guest.dispose();
    });

    it("finds a new route when the network changes, and carries on over the same connection", async () => {
        tracks = [VIDEO, AUDIO];
        const { guest, transport } = startGuest();
        const grantId = await play(guest);
        const [hostEnd] = fakeDirect.hosts.values();
        const [guestEnd] = fakeDirect.guests.values();
        const restartOffers = (): number =>
            call.sent.filter((entry) => entry.body.op === "stream" && entry.body.restart === true).length;

        hostEnd.dropRoute();
        // Meanwhile everything goes through the call, the call's picture and sound included.
        expect(host.isDirect(grantId)).toBe(false);
        expect(guest.directPicture).toBeNull();
        expect(transport.quiet.size).toBe(0);
        expect(transport.quietSound.size).toBe(0);
        await settle();

        // The host offered a new route straight away, the player took it, and the same connection carries on.
        expect(hostEnd.restarts).toHaveLength(1);
        expect(restartOffers()).toBe(1);
        expect(host.isDirect(grantId)).toBe(true);
        expect(guest.directPicture).toBe(FAKE_PICTURE);
        expect([...transport.quietSound]).toEqual([FakeCall.identityOf(alice)]);
        expect(fakeDirect.hosts.size).toBe(2);
        expect([...fakeDirect.guests.values()]).toEqual([guestEnd]);
        expect(guestEnd.isClosed).toBe(false);

        // Once it works, no more offers.
        await advance(RESTART_MS * 3);
        expect(restartOffers()).toBe(1);
        guest.dispose();
    });

    it("keeps offering new routes while none works, until one does, and the game goes through the call meanwhile", async () => {
        const { guest, pad, transport } = startGuest();
        const grantId = await play(guest);
        const [hostEnd] = fakeDirect.hosts.values();
        fakeDirect.reachable = false;
        hostEnd.dropRoute();
        await advance(RESTART_MS * 2 + 100);
        expect(hostEnd.restarts.length).toBe(3);
        expect(host.isDirect(grantId)).toBe(false);
        const throughCall = vi.spyOn(transport, "sendInput");
        pad.press(A);
        await advance(100);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        expect(throughCall).toHaveBeenCalled();

        fakeDirect.reachable = true;
        await advance(RESTART_MS);
        expect(host.isDirect(grantId)).toBe(true);
        guest.dispose();
    });

    it("makes a new connection when one that worked closes, and keeps trying less and less often", async () => {
        const { guest } = startGuest();
        const grantId = await play(guest);
        const offers = (): number =>
            call.sent.filter((entry) => entry.body.op === "stream" && entry.body.sdp_type === "offer").length;
        expect(offers()).toBe(1);

        fakeDirect.reachable = false;
        [...fakeDirect.guests.values()][0].close();
        await settle();
        expect(host.isDirect(grantId)).toBe(false);
        await advance(REOPEN_MS + 100);
        expect(offers()).toBe(2);
        // That one cannot connect either: it closes and the next try waits twice as long.
        [...fakeDirect.hosts.values()].at(-1)!.close();
        await settle();
        await advance(REOPEN_MS + 100);
        expect(offers()).toBe(2);
        await advance(REOPEN_MS);
        expect(offers()).toBe(3);

        fakeDirect.reachable = true;
        [...fakeDirect.hosts.values()].at(-1)!.close();
        await settle();
        await advance(REOPEN_MS * 4 + 100);
        expect(offers()).toBe(4);
        expect(host.isDirect(grantId)).toBe(true);
        expect(guest.directPicture).toBe(FAKE_PICTURE);
        guest.dispose();
    });

    it("follows the share to another window over the same connection", async () => {
        const { guest } = startGuest();
        const grantId = await play(guest);
        const [hostEnd] = fakeDirect.hosts.values();
        const otherWindow = { kind: "video", readyState: "live" } as MediaStreamTrack;
        tracks = [otherWindow];
        await advance(FOLLOW_MS + 100);
        expect(hostEnd.tracks).toEqual([otherWindow]);
        expect(hostEnd.isClosed).toBe(false);
        expect(host.isDirect(grantId)).toBe(true);
        guest.dispose();
    });

    it("makes the connection again when the share gains sound, so the sound comes straight too", async () => {
        const { guest, transport } = startGuest();
        const grantId = await play(guest);
        const [hostEnd] = fakeDirect.hosts.values();
        expect(guest.directSound).toBeNull();
        tracks = [VIDEO, AUDIO];
        await advance(FOLLOW_MS + 100);
        expect(hostEnd.isClosed).toBe(true);
        await advance(REOPEN_MS + 100);
        expect(host.isDirect(grantId)).toBe(true);
        expect(guest.directSound).toBe(FAKE_SOUND);
        expect([...transport.quietSound]).toEqual([FakeCall.identityOf(alice)]);
        guest.dispose();
    });

    it("sends the game as the host sets it, changing on the way, or with a new connection for another codec", async () => {
        const { guest } = startGuest();
        const grantId = await play(guest);
        const [hostEnd] = fakeDirect.hosts.values();
        expect(hostEnd.settings).toBe(DEFAULT_STREAM_SETTINGS);

        settings = { ...settings, frameRate: 120, maxKbps: 30_000 };
        await host.applySettings();
        expect(hostEnd.settings).toBe(settings);
        expect(hostEnd.isClosed).toBe(false);

        settings = { ...settings, codec: "AV1" };
        await host.applySettings();
        expect(hostEnd.isClosed).toBe(true);
        await advance(REOPEN_MS + 100);
        expect(host.isDirect(grantId)).toBe(true);
        expect([...fakeDirect.hosts.values()].at(-1)!.settings).toBe(settings);
        guest.dispose();
    });

    it("stops making connections for a seat that ended", async () => {
        const { guest } = startGuest();
        const grantId = await play(guest);
        const offers = (): number =>
            call.sent.filter((entry) => entry.body.op === "stream" && entry.body.sdp_type === "offer").length;
        [...fakeDirect.guests.values()][0].close();
        await settle();
        host.remove(grantId);
        await advance(REOPEN_MS * 4);
        expect(offers()).toBe(1);
        guest.dispose();
    });

    it("closes the direct connection when the seat ends, and the controller goes to rest", async () => {
        const { guest, pad } = startGuest();
        const grantId = await play(guest);
        pad.press(A);
        await advance(100);
        const [hostEnd] = fakeDirect.hosts.values();
        const [guestEnd] = fakeDirect.guests.values();

        host.remove(grantId);
        await advance(100);
        expect(hostEnd.isClosed).toBe(true);
        expect(guestEnd.isClosed).toBe(true);
        expect(guest.phase).toMatchObject({ kind: "ended", reason: "removed" });
        expect(sink.log.at(-1)).toBe("close 2");
        guest.dispose();
    });

    it("closes the guest's end when it stops playing, and the host's end with it", async () => {
        const { guest, transport } = startGuest();
        await play(guest);
        expect(transport.quiet.size).toBe(1);
        const [hostEnd] = fakeDirect.hosts.values();
        const [guestEnd] = fakeDirect.guests.values();
        guest.leave();
        await advance(100);
        expect(transport.quietSound.size).toBe(0);
        expect(guestEnd.isClosed).toBe(true);
        expect(hostEnd.isClosed).toBe(true);
        expect(host.seats.list).toEqual([]);
        expect(transport.quiet.size).toBe(0);
        guest.dispose();
    });

    it("offers nothing without a picture to send, and the game goes through the call", async () => {
        tracks = [];
        const { guest } = startGuest();
        const grantId = await play(guest);
        expect(call.lastTo(bob, "stream")).toBeUndefined();
        expect(host.isDirect(grantId)).toBe(false);
        guest.dispose();
    });

    it("lets a guest that cannot make direct connections play through the call", async () => {
        const { guest, pad } = startGuest(bob, false);
        const grantId = await play(guest);
        expect(call.lastTo(bob, "stream")).toMatchObject({ sdp_type: "offer" });
        expect(call.lastTo(alice, "stream")).toBeUndefined();
        expect(host.isDirect(grantId)).toBe(false);
        pad.press(A);
        await advance(100);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        guest.dispose();
    });

    it("answers only its host's offer for its own seat", async () => {
        const bobSide = startGuest();
        const grantId = await play(bobSide.guest);
        const answers = (): number =>
            call.sent.filter((entry) => entry.body.op === "stream" && entry.body.sdp_type === "answer").length;
        const before = answers();
        // A description that would connect, made by someone other than the host.
        const { sdp } = await FakeHostStream.offer([VIDEO], OPTIONS);
        const offer = { op: "stream", sdp_type: "offer", sdp } as const;

        // Someone else in the call cannot make the player connect to them.
        const carolSide = startGuest(carol);
        await carolSide.control.send(bob, { ...offer, session: host.sessionId, grant_id: grantId });
        await settle();
        expect(answers()).toBe(before);

        // Nor can the host, for a seat this device does not have.
        const other = btoa("x".repeat(16)).replace(/=+$/, "");
        call.deliverControl(alice, bob, { ...offer, session: host.sessionId, grant_id: other });
        await settle();
        expect(answers()).toBe(before);
        bobSide.guest.dispose();
        carolSide.guest.dispose();
    });

    it("takes the answer only from the player the seat belongs to", async () => {
        const accept = vi.spyOn(FakeHostStream.prototype, "accept");
        const { guest } = startGuest(bob, false);
        const grantId = await play(guest);
        const offered = call.lastTo(bob, "stream");
        const sdp = offered?.op === "stream" ? offered.sdp : "";
        const { sdp: answer } = await FakeGuestStream.answer(sdp, OPTIONS);
        call.join(carol);
        call.deliverControl(carol, alice, {
            op: "stream",
            session: host.sessionId,
            grant_id: grantId,
            sdp_type: "answer",
            sdp: answer,
        });
        await settle();
        expect(accept).not.toHaveBeenCalled();
        expect(host.isDirect(grantId)).toBe(false);

        // The player's own answer counts.
        call.deliverControl(bob, alice, {
            op: "stream",
            session: host.sessionId,
            grant_id: grantId,
            sdp_type: "answer",
            sdp: answer,
        });
        await settle();
        expect(accept).toHaveBeenCalledWith(answer);
        expect(host.isDirect(grantId)).toBe(true);
        guest.dispose();
    });

    it("closes every direct connection when hosting stops", async () => {
        const { guest } = startGuest();
        await play(guest);
        const [hostEnd] = fakeDirect.hosts.values();
        host.stop();
        await settle();
        expect(hostEnd.isClosed).toBe(true);
        expect(guest.directPicture).toBeNull();
        guest.dispose();
    });
});
