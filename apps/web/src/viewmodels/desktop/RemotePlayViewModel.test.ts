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
import { GuestEvent } from "../../activities/remote-play/RemotePlayGuest";
import { sameDevice, type Device, type PadSink } from "../../activities/remote-play/RemotePlaySeats";

const me = { userId: "@me:example.org", deviceId: "ME" };
const alice = { userId: "@alice:example.org", deviceId: "ALICE" };
const aliceShare = FakeCall.identityOf(alice);

class FakeElementCall extends EventEmitter {
    public readonly roomId = "!call:example.org";
    public screenShare = {
        available: true,
        sharing: false,
        remoteSharerIds: [] as string[],
        remoteSharerIdentities: [] as string[],
    };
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

    private readonly sharers: Device[] = [];

    /** Another device starts or stops sharing its screen. */
    public remoteShare(device: Device, sharing: boolean): void {
        const index = this.sharers.findIndex((sharer) => sameDevice(sharer, device));
        if (index >= 0) this.sharers.splice(index, 1);
        if (sharing) this.sharers.push(device);
        this.screenShare = {
            ...this.screenShare,
            remoteSharerIds: [...new Set(this.sharers.map((sharer) => sharer.userId))].sort(),
            remoteSharerIdentities: this.sharers.map((sharer) => FakeCall.identityOf(sharer)).sort(),
        };
        this.emit(CallEvent.ScreenShare, this.screenShare);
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
        installDriver: vi.fn(async () => "installed" as const),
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
        expect(vm.getSnapshot().host).toEqual({ kind: "off", unavailable: null, starting: false, driver: null });

        await vm.startHosting();
        expect(vm.getSnapshot().host).toEqual({ kind: "on", open: true, paused: false, seats: 4, players: [] });
        call.share(false);
        expect(vm.getSnapshot().host).toBeNull();
    });

    it("ends a seat only for a failure of its current controller", async () => {
        create();
        call.share(true);
        await vm.startHosting();
        const host = (vm as unknown as { host: { controllerFailed: (seat: number) => void; deps: { sink: PadSink } } })
            .host;
        const failed = vi.spyOn(host, "controllerFailed");
        const sink = host.deps.sink;
        // Seat 2 is opened, closed and opened again before the desktop app answers the first open.
        sink.open(2);
        sink.close(2);
        sink.open(2);
        const [first, second] = vi.mocked(pads.open).mock.calls.map(([, id]) => id);
        pads.emit({ type: "failed", seat: 2, id: first });
        expect(failed).not.toHaveBeenCalled();
        pads.emit({ type: "failed", seat: 2, id: second });
        expect(failed).toHaveBeenCalledExactlyOnceWith(2);
    });

    it("re-applies a seat's input once the desktop app put its current controller at rest", async () => {
        create();
        call.share(true);
        await vm.startHosting();
        const host = (vm as unknown as { host: { controllerRested: (seat: number) => void; deps: { sink: PadSink } } })
            .host;
        const rested = vi.spyOn(host, "controllerRested");
        const sink = host.deps.sink;
        sink.open(2);
        sink.close(2);
        sink.open(2);
        const [first, second] = vi.mocked(pads.open).mock.calls.map(([, id]) => id);
        pads.emit({ type: "rested", seat: 2, id: first });
        expect(rested).not.toHaveBeenCalled();
        pads.emit({ type: "rested", seat: 2, id: second });
        expect(rested).toHaveBeenCalledExactlyOnceWith(2);
    });

    it("explains why this device cannot host", async () => {
        pads = fakePads(false);
        window.electron = { remotePlay: pads } as unknown as typeof window.electron;
        create();
        call.share(true);
        await vm.startHosting();
        expect(vm.getSnapshot().host).toEqual({
            kind: "off",
            unavailable: "no_permission",
            starting: false,
            driver: null,
        });
    });

    describe("without the controller driver on Windows", () => {
        const missing = { available: false as const, problem: "missing_driver" as const };

        beforeEach(async () => {
            vi.mocked(pads.status).mockResolvedValue(missing);
            create();
            call.share(true);
            await vm.startHosting();
        });

        it("installs it in one go and carries on to hosting", async () => {
            expect(vm.getSnapshot().host).toMatchObject({
                kind: "off",
                unavailable: "missing_driver",
                driver: "ready",
            });
            let finish!: (result: "installed") => void;
            vi.mocked(pads.installDriver).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
            const installing = vm.installDriver();
            expect(vm.getSnapshot().host).toMatchObject({ driver: "installing" });
            // A second click while it installs does nothing more.
            void vm.installDriver();
            expect(pads.installDriver).toHaveBeenCalledOnce();
            vi.mocked(pads.status).mockResolvedValue({ available: true });
            finish("installed");
            await installing;
            expect(vm.getSnapshot().host).toMatchObject({ kind: "on", open: true });
        });

        it("asks for a restart when the installed driver is not there yet", async () => {
            await vm.installDriver();
            expect(vm.getSnapshot().host).toMatchObject({
                kind: "off",
                unavailable: "missing_driver",
                driver: "restart",
            });
        });

        it("says what the installer said", async () => {
            vi.mocked(pads.installDriver).mockResolvedValueOnce("restart");
            await vm.installDriver();
            expect(vm.getSnapshot().host).toMatchObject({ driver: "restart" });
        });

        it("offers the install again after a cancel, and a retry after a failure", async () => {
            vi.mocked(pads.installDriver).mockResolvedValueOnce("cancelled");
            await vm.installDriver();
            expect(vm.getSnapshot().host).toMatchObject({ driver: "ready" });
            vi.mocked(pads.installDriver).mockResolvedValueOnce("failed");
            await vm.installDriver();
            expect(vm.getSnapshot().host).toMatchObject({ driver: "failed" });
            vi.mocked(pads.installDriver).mockRejectedValueOnce(new Error("gone"));
            await vm.installDriver();
            expect(vm.getSnapshot().host).toMatchObject({ driver: "failed" });
        });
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
        call.remoteShare(alice, true);
        vm.showShares([aliceShare]);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        expect(vm.getSnapshot().guests).toEqual({
            [aliceShare]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: false,
                pressToJoin: false,
                busy: false,
            },
        });

        const pad = new FakeGamepad();
        gamepads = [pad];
        window.dispatchEvent(new Event("gamepadconnected"));
        // The only game on offer: a press on the new controller asks to join it.
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ hasController: true, pressToJoin: true });
        pad.press(0);
        await vi.waitFor(() =>
            expect(vm.getSnapshot().guests[aliceShare]).toEqual({ kind: "requesting", hostName: alice.userId }),
        );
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
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer" });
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

    it("shows an offer only beside its sharer's screen share", async () => {
        queueToDevice.mockClear();
        const host = network.join(alice);
        create();
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        expect(vm.getSnapshot().guests).toEqual({});
        // Nor does a controller press ask to play a game nobody can see.
        const pad = new FakeGamepad();
        gamepads = [pad];
        await new Promise((resolve) => setTimeout(resolve, 80));
        pad.press(0);
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(queueToDevice).not.toHaveBeenCalledWith(
            expect.objectContaining({
                batch: [expect.objectContaining({ payload: expect.objectContaining({ op: "request" }) })],
            }),
        );
        call.remoteShare(alice, true);
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer" });
    });

    it("does not guess between two devices of one person offering at once", async () => {
        const alicePhone = { userId: alice.userId, deviceId: "PHONE" };
        const phone = network.join(alicePhone);
        const host = network.join(alice);
        create();
        call.remoteShare(alice, true);
        call.remoteShare(alicePhone, true);
        vm.showShares([aliceShare, FakeCall.identityOf(alicePhone)]);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await phone.transport.sendOffer(encodeOffer({ session: "phoneSession1", open: true, seats: 4, players: [] }));
        await settle();
        const pad = new FakeGamepad();
        gamepads = [pad];
        await new Promise((resolve) => setTimeout(resolve, 80));
        pad.press(0);
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer" });
        // Each share has its own state and button: asking on the phone's share asks the phone. Neither promises
        // that a button press joins.
        expect(vm.getSnapshot().guests[FakeCall.identityOf(alicePhone)]).toMatchObject({
            kind: "offer",
            pressToJoin: false,
        });
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ pressToJoin: false });
        queueToDevice.mockClear();
        vm.requestToPlay(FakeCall.identityOf(alicePhone));
        await vi.waitFor(() =>
            expect(queueToDevice).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    batch: [
                        expect.objectContaining({ ...alicePhone, payload: expect.objectContaining({ op: "request" }) }),
                    ],
                }),
            ),
        );
    });

    it("does not join a game on a button press while its share is not on the stage", async () => {
        const host = network.join(alice);
        create();
        call.remoteShare(alice, true);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        const pad = new FakeGamepad();
        gamepads = [pad];
        window.dispatchEvent(new Event("gamepadconnected"));
        // Someone else is in the spotlight: the offer's tile is not shown, so a press asks nobody.
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer", pressToJoin: false });
        queueToDevice.mockClear();
        await new Promise((resolve) => setTimeout(resolve, 80));
        pad.press(0);
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(queueToDevice).not.toHaveBeenCalled();
        pad.press(0, false);
        await new Promise((resolve) => setTimeout(resolve, 80));
        // Once it is shown, the press joins.
        vm.showShares([aliceShare]);
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ pressToJoin: true });
        await new Promise((resolve) => setTimeout(resolve, 80));
        pad.press(0);
        await vi.waitFor(() => expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "requesting" }));
    });

    it("keeps a game joinable by button press while any stage still shows it", async () => {
        const host = network.join(alice);
        create();
        call.remoteShare(alice, true);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        gamepads = [new FakeGamepad()];
        window.dispatchEvent(new Event("gamepadconnected"));
        const hideInRoom = vm.showShares([aliceShare]);
        const hideInPopout = vm.showShares([aliceShare]);
        hideInRoom();
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ pressToJoin: true });
        hideInPopout();
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ pressToJoin: false });
    });

    it("lets go of the controller at once when the call's only window loses focus", () => {
        create();
        const setFocused = vi.spyOn(
            (vm as unknown as { guest: { setFocused: (focused: boolean) => void } }).guest,
            "setFocused",
        );
        vi.spyOn(document, "hasFocus").mockReturnValue(false);
        window.dispatchEvent(new Event("blur"));
        expect(setFocused).toHaveBeenLastCalledWith(false);
    });

    describe("with the stage popped out", () => {
        let popout: Window;
        let setFocused: ReturnType<typeof vi.fn>;

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
            create();
            setFocused = vi.spyOn(
                (vm as unknown as { guest: { setFocused: (focused: boolean) => void } }).guest,
                "setFocused",
            ) as unknown as ReturnType<typeof vi.fn>;
            popout = Object.assign(new EventTarget(), {
                document: { hasFocus: vi.fn(() => false) },
                navigator: { getGamepads: vi.fn(() => []) },
            }) as unknown as Window;
            vm.watchStageWindow(popout);
            vi.spyOn(document, "hasFocus").mockReturnValue(false);
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        it("keeps playing while it gains focus a little after this window loses it", () => {
            const moving = vi.spyOn((vm as unknown as { guest: { focusMoving: () => void } }).guest, "focusMoving");
            window.dispatchEvent(new Event("blur"));
            expect(moving).toHaveBeenCalled();
            vi.advanceTimersByTime(30);
            vi.mocked(popout.document.hasFocus).mockReturnValue(true);
            popout.dispatchEvent(new Event("focus"));
            vi.runAllTimers();
            expect(setFocused).toHaveBeenLastCalledWith(true);
            expect(setFocused).not.toHaveBeenCalledWith(false);
        });

        it("lets go on time from the first blur, however many follow", () => {
            window.dispatchEvent(new Event("blur"));
            vi.advanceTimersByTime(40);
            popout.dispatchEvent(new Event("blur"));
            vi.advanceTimersByTime(40);
            window.dispatchEvent(new Event("blur"));
            vi.advanceTimersByTime(15);
            expect(setFocused).toHaveBeenLastCalledWith(false);
        });

        it("stops once no call window has focus", () => {
            vi.mocked(popout.document.hasFocus).mockReturnValue(true);
            popout.dispatchEvent(new Event("focus"));
            vi.mocked(popout.document.hasFocus).mockReturnValue(false);
            popout.dispatchEvent(new Event("blur"));
            vi.runAllTimers();
            expect(setFocused).toHaveBeenLastCalledWith(false);
        });

        it("reads a controller this window sees while the popped-out stage does not see it yet", () => {
            gamepads = [new FakeGamepad()];
            vi.mocked(popout.document.hasFocus).mockReturnValue(true);
            expect((vm as unknown as { gamepads: () => unknown[] }).gamepads()).toEqual(gamepads);
            // And one only the popped-out stage sees.
            const seenThere = new FakeGamepad();
            gamepads = [];
            vi.mocked(popout.navigator.getGamepads).mockReturnValue([seenThere as unknown as Gamepad]);
            expect((vm as unknown as { gamepads: () => unknown[] }).gamepads()).toEqual([seenThere]);
        });
    });

    it("does not offer another game while this device asks to play one", async () => {
        const bobDevice = { userId: "@bob:example.org", deviceId: "BOB" };
        const bobShare = FakeCall.identityOf(bobDevice);
        const host = network.join(alice);
        const bob = network.join(bobDevice);
        create();
        call.remoteShare(alice, true);
        call.remoteShare(bobDevice, true);
        vm.showShares([aliceShare, bobShare]);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await bob.transport.sendOffer(encodeOffer({ session: "bobSession1", open: true, seats: 4, players: [] }));
        await settle();
        expect(vm.getSnapshot().guests[bobShare]).toMatchObject({ kind: "offer", busy: false });
        vm.requestToPlay(aliceShare);
        await vi.waitFor(() => expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "requesting" }));
        expect(vm.getSnapshot().guests[bobShare]).toMatchObject({ kind: "offer", busy: true });
        vm.cancelRequest();
        expect(vm.getSnapshot().guests[bobShare]).toMatchObject({ kind: "offer", busy: false });
    });

    it("does not show one device's offer on the share of another device of the same person", async () => {
        const alicePhone = { userId: alice.userId, deviceId: "PHONE" };
        network.join(alicePhone);
        const host = network.join(alice);
        create();
        call.remoteShare(alice, true);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer" });
        // The laptop's share ends while the phone's goes on; the laptop's announcement is still fresh.
        call.remoteShare(alice, false);
        call.remoteShare(alicePhone, true);
        expect(vm.getSnapshot().guests).toEqual({});
        // Nor does asking on the phone's share ask the laptop.
        queueToDevice.mockClear();
        vm.requestToPlay(FakeCall.identityOf(alicePhone));
        vm.requestToPlay(aliceShare);
        await settle();
        expect(queueToDevice).not.toHaveBeenCalled();
    });

    it("clears an ended game's message on time, however often hosts announce", () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            create();
            const guest = (vm as unknown as { guest: { emit: (event: GuestEvent) => void; phase: unknown } }).guest;
            Object.assign(guest, { _phase: { kind: "ended", host: alice, reason: "removed" } });
            guest.emit(GuestEvent.Changed);
            vi.advanceTimersByTime(5000);
            // An announcement arrives: the guest changes, its game does not.
            guest.emit(GuestEvent.Changed);
            vi.advanceTimersByTime(3500);
            expect(guest.phase).toEqual({ kind: "idle" });
        } finally {
            vi.useRealTimers();
        }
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
