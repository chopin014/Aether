/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeCall, FakeGamepad, RecordingSink, settle, type FakeControl } from "./RemotePlayFakes";
import { HEARTBEAT_MS, REQUEST_TIMEOUT_MS, RemotePlayGuest } from "./RemotePlayGuest";
import { RemotePlayHost } from "./RemotePlayHost";
import { PadButton } from "./RemotePlayPad";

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

    async function advance(ms: number): Promise<void> {
        await vi.advanceTimersByTimeAsync(ms);
        await settle();
    }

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
        vi.useRealTimers();
    });

    async function play(padIndex = 0): Promise<void> {
        await guest.request(alice, padIndex);
        await settle();
        await host.allow(host.requests[0].requestId);
        await advance(50);
        await advance(50);
    }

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

    it("holds the controller at rest while the app has no focus", async () => {
        await play();
        pads[0]!.press(A);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
        guest.setFocused(false);
        await advance(50);
        expect(sink.log.at(-1)).toBe("apply 2 0");
        guest.setFocused(true);
        await advance(50);
        expect(sink.log.at(-1)).toBe(`apply 2 ${PadButton.A}`);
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
});
