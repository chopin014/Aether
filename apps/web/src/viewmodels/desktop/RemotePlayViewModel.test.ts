/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import type { RemotePlayPadApi, RemotePlayPadEvent } from "shared-types";

import { CallEvent, type ElementCall } from "../../models/Call";
import { RemotePlayViewModel } from "./RemotePlayViewModel";
import { FakeCall, FakeGamepad, settle, type FakeTransport } from "../../activities/remote-play/RemotePlayFakes";
import { encodeOffer } from "../../activities/remote-play/RemotePlayProtocol";

const me = { userId: "@me:example.org", deviceId: "ME" };
const alice = { userId: "@alice:example.org", deviceId: "ALICE" };

class FakeElementCall extends EventEmitter {
    public readonly roomId = "!call:example.org";
    public screenShare = { available: true, sharing: false, remoteSharerIds: [] as string[] };
    public remotePlayTransport: FakeTransport | null = null;
    public readonly session: {
        memberships: { userId: string; deviceId: string }[];
        aetherSendSealed: () => Promise<[]>;
    };

    public constructor(network: FakeCall) {
        super();
        this.session = {
            get memberships() {
                return network.members;
            },
            aetherSendSealed: async () => [],
        };
    }

    public share(sharing: boolean): void {
        this.screenShare = { ...this.screenShare, sharing };
        this.emit(CallEvent.ScreenShare, this.screenShare);
    }
}

const queueToDevice = vi.fn(async () => {});

function fakeClient(): MatrixClient {
    const emitter = new EventEmitter();
    const crypto = {
        encryptToDeviceMessages: async (type: string, devices: unknown[], payload: unknown) => ({
            eventType: "m.room.encrypted",
            batch: devices.map((device) => ({ ...(device as object), payload })),
        }),
        getDeviceVerificationStatus: async () => null,
    };
    return Object.assign(emitter, {
        getUserId: () => me.userId,
        getDeviceId: () => me.deviceId,
        getCrypto: () => crypto,
        getRoom: () => null,
        queueToDevice,
    }) as unknown as MatrixClient;
}

function fakePads(available = true): RemotePlayPadApi & { emit: (event: RemotePlayPadEvent) => void } {
    const listeners = new Set<(event: RemotePlayPadEvent) => void>();
    return {
        status: vi.fn(async () =>
            available ? { available: true as const } : { available: false as const, problem: "no_permission" as const },
        ),
        open: vi.fn(),
        apply: vi.fn(),
        close: vi.fn(),
        renew: vi.fn(),
        onEvent: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        emit: (event) => listeners.forEach((listener) => listener(event)),
    };
}

describe("RemotePlayViewModel", () => {
    let network: FakeCall;
    let call: FakeElementCall;
    let pads: ReturnType<typeof fakePads>;
    let release: () => void;
    let vm: RemotePlayViewModel;
    let gamepads: (FakeGamepad | null)[];

    function create(): void {
        const acquired = RemotePlayViewModel.acquire({
            client: fakeClient(),
            call: call as unknown as ElementCall,
        });
        vm = acquired.vm;
        release = acquired.release;
    }

    beforeEach(() => {
        network = new FakeCall();
        call = new FakeElementCall(network);
        call.remotePlayTransport = network.join(me).transport;
        pads = fakePads();
        window.electron = { remotePlay: pads } as unknown as typeof window.electron;
        gamepads = [];
        // happy-dom has no Gamepad API.
        Object.defineProperty(navigator, "getGamepads", {
            configurable: true,
            value: () => gamepads,
        });
    });

    afterEach(() => {
        release?.();
        window.electron = undefined;
        delete (navigator as { getGamepads?: unknown }).getGamepads;
        vi.restoreAllMocks();
    });

    it("offers hosting only while sharing the screen", async () => {
        create();
        expect(vm.getSnapshot().host).toBeNull();
        call.share(true);
        expect(vm.getSnapshot().host).toEqual({ kind: "off", unavailable: null, starting: false });

        await vm.startHosting();
        expect(vm.getSnapshot().host).toEqual({ kind: "on", open: true, paused: false, seats: 4, players: [] });
        call.share(false);
        expect(vm.getSnapshot().host).toBeNull();
    });

    it("explains why this device cannot host", async () => {
        pads = fakePads(false);
        window.electron = { remotePlay: pads } as unknown as typeof window.electron;
        create();
        call.share(true);
        await vm.startHosting();
        expect(vm.getSnapshot().host).toEqual({ kind: "off", unavailable: "no_permission", starting: false });
    });

    it("cannot host outside the desktop app", () => {
        window.electron = undefined;
        create();
        call.share(true);
        expect(vm.getSnapshot().host).toMatchObject({ kind: "off", unavailable: "not_desktop" });
    });

    it("pauses and stops hosting", async () => {
        create();
        call.share(true);
        await vm.startHosting();
        vm.setPaused(true);
        expect(vm.getSnapshot().host).toMatchObject({ kind: "on", paused: true });
        vm.setOpen(false);
        expect(vm.getSnapshot().host).toMatchObject({ kind: "on", open: false });
        vm.stopHosting();
        expect(vm.getSnapshot().host).toMatchObject({ kind: "off" });
    });

    it("shows a sharer's offer and asks them on a button press", async () => {
        const host = network.join(alice);
        create();
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        expect(vm.getSnapshot().guests).toEqual({
            [alice.userId]: { kind: "offer", open: true, full: false, hasController: false },
        });

        const pad = new FakeGamepad();
        gamepads = [pad];
        pad.press(0);
        await vi.waitFor(() => expect(vm.getSnapshot().guests[alice.userId]).toEqual({ kind: "requesting" }));
        expect(queueToDevice).toHaveBeenLastCalledWith(
            expect.objectContaining({
                batch: [
                    expect.objectContaining({
                        ...alice,
                        payload: expect.objectContaining({ op: "request", session: "aliceSession1" }),
                    }),
                ],
            }),
        );

        vm.cancelRequest();
        expect(vm.getSnapshot().guests[alice.userId]).toMatchObject({ kind: "offer" });
    });

    it("tells the other side it is going before closing its messages", () => {
        create();
        const parts = vm as unknown as {
            control: { dispose: () => void };
            guest: { dispose: () => void };
        };
        const control = vi.spyOn(parts.control, "dispose");
        const guest = vi.spyOn(parts.guest, "dispose");
        release();
        expect(guest.mock.invocationCallOrder[0]).toBeLessThan(control.mock.invocationCallOrder[0]);
    });

    it("is shared by every view of a call and disposed with the last", () => {
        create();
        const second = RemotePlayViewModel.acquire({ client: fakeClient(), call: call as unknown as ElementCall });
        expect(second.vm).toBe(vm);
        second.release();
        expect(vm.isDisposed).toBe(false);
        release();
        expect(vm.isDisposed).toBe(true);
    });
});
