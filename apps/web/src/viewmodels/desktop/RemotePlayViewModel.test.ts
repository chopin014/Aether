// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import type { RemotePlayPadApi, RemotePlayPadEvent } from "shared-types";

import { CallEvent, type ElementCall } from "../../models/Call";
import { RemotePlayViewModel } from "./RemotePlayViewModel";
import { FakeCall, FakeGamepad, settle, type FakeTransport } from "../../activities/remote-play/remote-play-mocks";
import { encodeOffer } from "../../activities/remote-play/RemotePlayProtocol";
import { GuestEvent, type RemotePlayGuest } from "../../activities/remote-play/RemotePlayGuest";
import { HostEvent, type PendingRequest, type RemotePlayHost } from "../../activities/remote-play/RemotePlayHost";
import { DeskButton } from "../../activities/remote-play/RemotePlayDesk";
import { sameDevice, type Device, type PadSink, type SeatInfo } from "../../activities/remote-play/RemotePlaySeats";
import { RemotePlaySound } from "../../activities/remote-play/RemotePlaySound";
import { NO_STATS } from "../../activities/remote-play/RemotePlayStreamStats";
import type { Routes } from "../../activities/remote-play/RemotePlayTransport";
import SettingsStore from "../../settings/SettingsStore";
import { StreamWatching } from "../../utils/call/StreamWatching";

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
    public readonly streamWatching = new StreamWatching();
    /** The people in the call, by member. */
    public participants = new Map<string, Set<string>>([[me.userId, new Set([me.deviceId])]]);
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

    public sharingComputer = false;
    public setSharingComputer(sharing: boolean): void {
        this.sharingComputer = sharing;
    }

    /** Sets how many people are in the call. */
    public setPeople(count: number): void {
        this.participants = new Map(
            Array.from({ length: count }, (_, index) => [`@person${index}:example.org`, new Set(["DEVICE"])]),
        );
        this.emit(CallEvent.Participants, this.participants, new Map());
    }

    public share(sharing: boolean): void {
        this.screenShare = { ...this.screenShare, sharing };
        this.emit(CallEvent.ScreenShare, this.screenShare);
    }
}

const queueToDevice = vi.fn(async () => {});

let turnServers: { urls: string[]; username: string; credential: string }[] = [];
/** How this device's own verification looks to the app: trusted by itself only, unless a test says otherwise. */
const UNSIGNED_OWN_DEVICE = { signedByOwner: false, crossSigningVerified: false, localVerified: true };
let ownDeviceStatus: { signedByOwner: boolean; crossSigningVerified: boolean; localVerified: boolean } | null =
    UNSIGNED_OWN_DEVICE;
let fallbackAllowed = false;

function fakeClient(): MatrixClient {
    const emitter = new EventEmitter();
    const crypto = {
        encryptToDeviceMessages: async (type: string, devices: unknown[], payload: unknown) => ({
            eventType: "m.room.encrypted",
            batch: devices.map((device) => ({ ...(device as object), payload })),
        }),
        getDeviceVerificationStatus: async (userId: string, deviceId: string) =>
            userId === me.userId && deviceId === me.deviceId ? ownDeviceStatus : null,
    };
    return Object.assign(emitter, {
        getUserId: () => me.userId,
        getDeviceId: () => me.deviceId,
        getCrypto: () => crypto,
        getRoom: () => null,
        getRooms: () => [],
        queueToDevice,
        getTurnServers: () => turnServers,
        isFallbackICEServerAllowed: () => fallbackAllowed,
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
        confirmControl: vi.fn(async () => true),
        openDesk: vi.fn(),
        applyDesk: vi.fn(),
        closeDesk: vi.fn(),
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
    /** Whether the person chose to let others play in their shares; most tests start hosting themselves. */
    let letOthersPlaySetting: boolean | null;

    function create(): void {
        const acquired = RemotePlayViewModel.acquire({
            client: fakeClient(),
            call: call as unknown as ElementCall,
        });
        vm = acquired.vm;
        release = acquired.release;
    }

    beforeEach(() => {
        ownDeviceStatus = UNSIGNED_OWN_DEVICE;
        letOthersPlaySetting = false;
        const getValue = SettingsStore.getValue.bind(SettingsStore);
        vi.spyOn(SettingsStore, "getValue").mockImplementation(((name: string, ...rest: unknown[]) =>
            name === "desktopLetOthersPlay"
                ? letOthersPlaySetting
                : (getValue as (...args: unknown[]) => unknown)(name, ...rest)) as typeof SettingsStore.getValue);
        const setValue = SettingsStore.setValue.bind(SettingsStore);
        vi.spyOn(SettingsStore, "setValue").mockImplementation(async (name, roomId, level, value) => {
            if (name !== "desktopLetOthersPlay") return setValue(name, roomId, level, value);
            letOthersPlaySetting = value as boolean | null;
        });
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
        localStorage.removeItem("aether_remote_play_pad_type");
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
        expect(vm.getSnapshot().host).toEqual({
            kind: "on",
            open: true,
            paused: false,
            seats: 4,
            players: [],
            tookBackFrom: null,
            stream: { frameRate: 60, maxHeight: null, maxKbps: null, codec: null },
            codecs: [],
        });
        call.share(false);
        expect(vm.getSnapshot().host).toBeNull();
    });

    describe("sharing the computer", () => {
        it("lets others ask to join in as soon as a share starts, in a small call", async () => {
            letOthersPlaySetting = null;
            call.setPeople(3);
            create();
            expect(vm.getSnapshot().letOthersPlay).toBe(true);
            expect(vm.getSnapshot().shareComputer).toBe("off");
            call.share(true);
            expect(vm.getSnapshot().shareComputer).toBe("starting");
            await settle();
            expect(vm.getSnapshot().host?.kind).toBe("on");
            expect(vm.getSnapshot().shareComputer).toBe("on");
            // The call tells its other views, such as the voice panel, that the computer is shared.
            expect(call.sharingComputer).toBe(true);
            call.share(false);
            expect(vm.getSnapshot().shareComputer).toBe("off");
            expect(call.sharingComputer).toBe(false);
        });

        it("leaves a share in a big call for watching until the person lets others play", async () => {
            letOthersPlaySetting = null;
            call.setPeople(9);
            create();
            expect(vm.getSnapshot().letOthersPlay).toBe(false);
            call.share(true);
            await settle();
            expect(vm.getSnapshot().host).toEqual({ kind: "off", unavailable: null, starting: false, driver: null });
            expect(pads.status).not.toHaveBeenCalled();

            vm.setLetOthersPlay(true);
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("on");
            expect(vm.getSnapshot().letOthersPlay).toBe(true);
            // Remembered for every share from now on.
            expect(SettingsStore.setValue).toHaveBeenCalledWith("desktopLetOthersPlay", null, "device", true);
        });

        it("follows the size of the call until the person chooses", () => {
            letOthersPlaySetting = null;
            call.setPeople(9);
            create();
            expect(vm.getSnapshot().letOthersPlay).toBe(false);
            call.setPeople(8);
            expect(vm.getSnapshot().letOthersPlay).toBe(true);
            letOthersPlaySetting = false;
            call.setPeople(2);
            expect(vm.getSnapshot().letOthersPlay).toBe(false);
        });

        it("only shows the screen when the person chose so, however small the call", async () => {
            letOthersPlaySetting = false;
            call.setPeople(2);
            create();
            expect(vm.getSnapshot().letOthersPlay).toBe(false);
            call.share(true);
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("off");
            expect(pads.status).not.toHaveBeenCalled();
        });

        it("stops letting others play at once when the person turns it off during a share", async () => {
            letOthersPlaySetting = null;
            create();
            call.share(true);
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("on");
            vm.setLetOthersPlay(false);
            expect(vm.getSnapshot().shareComputer).toBe("off");
            expect(vm.getSnapshot().letOthersPlay).toBe(false);
            // The share goes on, for watching.
            expect(vm.getSnapshot().host).toEqual({ kind: "off", unavailable: null, starting: false, driver: null });
        });

        it("does not let others play once turned off while it was starting, or before the share comes back", async () => {
            letOthersPlaySetting = null;
            create();
            call.share(true);
            expect(vm.getSnapshot().shareComputer).toBe("starting");
            vm.setLetOthersPlay(false);
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("off");

            // Off and on again while it starts: the last choice counts.
            vm.setLetOthersPlay(true);
            vm.setLetOthersPlay(false);
            vm.setLetOthersPlay(true);
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("on");

            // The share stops, and starts again at once after the person turned it off.
            call.share(false);
            vm.setLetOthersPlay(false);
            call.share(true);
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("off");
        });

        it("changes nothing for a share already on when the call's views open", async () => {
            letOthersPlaySetting = null;
            call.share(true);
            create();
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("off");
        });

        it("goes on letting others play when the share starts again at once, as turning its sound on does", async () => {
            create();
            call.share(true);
            await vm.startHosting();
            expect(vm.getSnapshot().shareComputer).toBe("on");
            // The share stops and starts again with its sound.
            call.share(false);
            expect(vm.getSnapshot().host).toBeNull();
            call.share(true);
            await settle();
            expect(vm.getSnapshot().shareComputer).toBe("on");
        });

        it("does not let others play in a share started long after, or after they were stopped", async () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            try {
                create();
                call.share(true);
                await vm.startHosting();
                call.share(false);
                vi.setSystemTime(Date.now() + 60_000);
                call.share(true);
                await settle();
                expect(vm.getSnapshot().shareComputer).toBe("off");

                await vm.startHosting();
                expect(vm.getSnapshot().shareComputer).toBe("on");
                // Stopped on purpose: a share right after only shows the screen.
                vm.stopHosting();
                call.share(false);
                call.share(true);
                await settle();
                expect(vm.getSnapshot().shareComputer).toBe("off");
            } finally {
                vi.useRealTimers();
            }
        });

        it("cannot be shared outside the desktop app", () => {
            window.electron = undefined;
            create();
            expect(vm.getSnapshot().shareComputer).toBe("unavailable");
        });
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

    it("shows a sharer's offer and asks them only from its button", async () => {
        const host = network.join(alice);
        create();
        call.remoteShare(alice, true);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        expect(vm.getSnapshot().guests).toEqual({
            [aliceShare]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: false,
                busy: false,
                control: false,
                controlNeedsVerifiedDevice: false,
            },
        });

        const pad = new FakeGamepad();
        gamepads = [pad];
        window.dispatchEvent(new Event("gamepadconnected"));
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ hasController: true });
        // A press on the controller is for whatever the person is doing: it never asks to join.
        queueToDevice.mockClear();
        pad.press(0);
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(queueToDevice).not.toHaveBeenCalled();
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer" });

        vm.requestToPlay(aliceShare);
        await vi.waitFor(() =>
            expect(vm.getSnapshot().guests[aliceShare]).toEqual({
                kind: "requesting",
                hostName: alice.userId,
                control: false,
            }),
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

    it("asks to play as the kind of controller in hand, unless the person chose one", async () => {
        const host = network.join(alice);
        create();
        call.remoteShare(alice, true);
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await settle();
        const pad = Object.assign(new FakeGamepad(), { id: "Sony DualSense Wireless Controller (Vendor: 054c)" });
        gamepads = [pad];
        window.dispatchEvent(new Event("gamepadconnected"));
        expect(vm.getSnapshot().padType).toBe("dualshock4");
        const requested = (): unknown =>
            expect(queueToDevice).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    batch: [
                        expect.objectContaining({
                            payload: expect.objectContaining({ op: "request", pad_type: "dualshock4" }),
                        }),
                    ],
                }),
            );
        vm.requestToPlay(aliceShare);
        await vi.waitFor(requested);
        vm.cancelRequest();

        // A choice the person made wins over what the controller looks like.
        vm.setPadType("xbox360");
        expect(vm.getSnapshot().padType).toBe("xbox360");
        gamepads = [Object.assign(new FakeGamepad(), { id: "Wireless Controller (Vendor: 054c Product: 09cc)" })];
        window.dispatchEvent(new Event("gamepadconnected"));
        expect(vm.getSnapshot().padType).toBe("xbox360");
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
        await host.transport.sendOffer(encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [] }));
        await phone.transport.sendOffer(encodeOffer({ session: "phoneSession1", open: true, seats: 4, players: [] }));
        await settle();
        // Each share has its own state and button: asking on the phone's share asks the phone.
        expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer" });
        expect(vm.getSnapshot().guests[FakeCall.identityOf(alicePhone)]).toMatchObject({ kind: "offer" });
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
                document: Object.assign(new EventTarget(), { hasFocus: vi.fn(() => false) }),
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

    describe("giving control of this computer", () => {
        const bob = { userId: "@bob:example.org", deviceId: "BOB" };
        const request = (extra: Partial<PendingRequest> = {}): PendingRequest => ({
            requestId: "r1",
            from: bob,
            trust: "verified",
            control: true,
            at: 0,
            ...extra,
        });
        const seat: SeatInfo = {
            seat: 2,
            holder: bob,
            grantId: "g1",
            phase: "active",
            control: "active",
            permissions: { controller: true, keyboard: true, mouse: true, clipboard: false },
            granular: true,
            revision: 0,
        };
        let host: RemotePlayHost;
        let holder: SeatInfo | undefined;
        let requests: PendingRequest[];

        beforeEach(async () => {
            create();
            call.share(true);
            await vm.startHosting();
            host = (vm as unknown as { host: RemotePlayHost }).host;
            holder = undefined;
            vi.spyOn(host.seats, "controlHolder", "get").mockImplementation(() => holder);
            requests = [request()];
            vi.spyOn(host, "requests", "get").mockImplementation(() => requests);
            vi.spyOn(host, "canGrantControl").mockImplementation(() => !holder);
            vi.spyOn(host, "allow").mockImplementation(async (_id, control) => {
                if (control) holder = seat;
                return seat;
            });
            host.emit(HostEvent.Changed);
        });

        it("shows the host how the game reaches each player", () => {
            vi.spyOn(host.seats, "list", "get").mockReturnValue([seat]);
            const stats = { ...NO_STATS, fps: 60, encodeMs: 2 };
            const directStats = vi.spyOn(host, "directStats").mockReturnValue(stats);
            host.emit(HostEvent.Changed);
            expect(vm.getSnapshot().host).toMatchObject({ players: [{ grantId: "g1", direct: stats }] });
            expect(directStats).toHaveBeenCalledWith("g1");
            directStats.mockReturnValue(null);
            host.emit(HostEvent.Changed);
            expect(vm.getSnapshot().host).toMatchObject({ players: [{ grantId: "g1", direct: null }] });
        });

        it("asks the desktop app's own question before giving control", async () => {
            expect(vm.getSnapshot().requests).toEqual([
                expect.objectContaining({ id: "r1", control: true, controlBlocked: null, confirming: false }),
            ]);
            let answer!: (agreed: boolean) => void;
            vi.mocked(pads.confirmControl).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
            const allowing = vm.allow("r1", true);
            expect(pads.confirmControl).toHaveBeenCalledWith(bob.userId, bob.userId);
            expect(vm.getSnapshot().requests[0]).toMatchObject({ confirming: true });
            // Nothing is given while the question is open, not even to a second click.
            void vm.allow("r1", true);
            expect(pads.confirmControl).toHaveBeenCalledOnce();
            expect(host.allow).not.toHaveBeenCalled();
            answer(true);
            await allowing;
            expect(host.allow).toHaveBeenCalledWith("r1", true, expect.any(Function));
            expect(pads.closeDesk).not.toHaveBeenCalled();
        });

        it("confirms before enabling the mouse for a seated guest and leaves controller changes immediate", async () => {
            vi.spyOn(host.seats, "list", "get").mockReturnValue([seat]);
            vi.spyOn(host, "canChangeDesktopInput").mockReturnValue(true);
            const change = vi.spyOn(host, "changePermissions").mockReturnValue(true);
            const answer = Promise.withResolvers<boolean>();
            vi.mocked(pads.confirmControl).mockReturnValueOnce(answer.promise);
            const granting = vm.setPlayerPermission(seat.grantId, "mouse", true);
            expect(pads.confirmControl).toHaveBeenCalledExactlyOnceWith(bob.userId, bob.userId);
            expect(change).not.toHaveBeenCalled();
            await vm.setPlayerPermission(seat.grantId, "controller", false);
            expect(change).toHaveBeenCalledExactlyOnceWith(seat.grantId, { controller: false });
            answer.resolve(true);
            await granting;
            expect(change).toHaveBeenLastCalledWith(seat.grantId, { mouse: true });
        });

        it("gives nothing when the host says no in the desktop app, and keeps the request", async () => {
            vi.mocked(pads.confirmControl).mockResolvedValueOnce(false);
            await vm.allow("r1", true);
            expect(host.allow).not.toHaveBeenCalled();
            expect(vm.getSnapshot().requests[0]).toMatchObject({ id: "r1", confirming: false });
        });

        it("forgets the host's agreement when the request went meanwhile", async () => {
            vi.mocked(host.allow).mockResolvedValueOnce(null);
            await vm.allow("r1", true);
            expect(pads.closeDesk).toHaveBeenCalled();
        });

        it("lets them play with a controller only, without asking", async () => {
            await vm.allow("r1", false);
            expect(pads.confirmControl).not.toHaveBeenCalled();
            expect(host.allow).toHaveBeenCalledWith("r1", false);
        });

        it("says why control cannot be given", () => {
            requests = [request({ trust: "unverified" }), request({ requestId: "r2", trust: "signed" })];
            holder = { ...seat, holder: { userId: "@carol:example.org", deviceId: "CAROL" } };
            host.emit(HostEvent.Changed);
            expect(vm.getSnapshot().requests.map((entry) => entry.controlBlocked)).toEqual(["unverified", "taken"]);
        });

        it("lets go of the keyboard and mouse in the desktop app once nobody has control", async () => {
            await vm.allow("r1", true);
            expect(vm.getSnapshot().host).toMatchObject({ players: [] });
            holder = undefined;
            host.emit(HostEvent.Changed);
            expect(pads.closeDesk).toHaveBeenCalledOnce();
        });

        it("takes control back from the stop key, and says so for a moment", async () => {
            vi.useFakeTimers();
            try {
                await vm.allow("r1", true);
                const reclaim = vi.spyOn(host, "reclaimControl").mockImplementation(() => {
                    holder = undefined;
                    host.emit(HostEvent.Changed);
                });
                pads.emit({ type: "control-ended", reason: "stop_key" });
                expect(reclaim).toHaveBeenCalled();
                expect(vm.getSnapshot().host).toMatchObject({ tookBackFrom: bob.userId });
                vi.advanceTimersByTime(8000);
                expect(vm.getSnapshot().host).toMatchObject({ tookBackFrom: null });
            } finally {
                vi.useRealTimers();
            }
        });

        it("takes control back from the banner", async () => {
            await vm.allow("r1", true);
            const reclaim = vi.spyOn(host, "reclaimControl");
            vm.takeBackControl();
            expect(reclaim).toHaveBeenCalled();
        });

        it("reclaims desktop input when the keyboard and mouse cannot be made, and passes on their rests", async () => {
            await vm.allow("r1", true);
            const reclaim = vi.spyOn(host, "reclaimControl");
            const rested = vi.spyOn(host, "deskRested");
            const sink = (host as unknown as { deps: { sink: PadSink } }).deps.sink;
            sink.openDesk();
            const [id] = vi.mocked(pads.openDesk).mock.calls.at(-1)!;
            pads.emit({ type: "desk-rested", id: id + 1 });
            expect(rested).not.toHaveBeenCalled();
            pads.emit({ type: "desk-rested", id });
            expect(rested).toHaveBeenCalledOnce();
            pads.emit({ type: "desk-failed", id: id + 1 });
            expect(reclaim).not.toHaveBeenCalled();
            pads.emit({ type: "desk-failed", id });
            expect(reclaim).toHaveBeenCalledOnce();
        });

        it("lets go when hosting stops", async () => {
            await vm.allow("r1", true);
            vm.stopHosting();
            expect(pads.closeDesk).toHaveBeenCalled();
        });
    });

    describe("controlling someone's computer", () => {
        beforeEach(async () => {
            const host = network.join(alice);
            create();
            call.remoteShare(alice, true);
            await host.transport.sendOffer(
                encodeOffer({ session: "aliceSession1", open: true, seats: 4, players: [], control: true }),
            );
            await settle();
        });

        it("says control needs this device verified, until it is", async () => {
            await vi.waitFor(() =>
                expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({
                    control: true,
                    controlNeedsVerifiedDevice: true,
                }),
            );
            // Verified elsewhere meanwhile: coming back to the app finds out.
            ownDeviceStatus = { signedByOwner: true, crossSigningVerified: false, localVerified: true };
            window.dispatchEvent(new Event("focus"));
            await vi.waitFor(() =>
                expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ controlNeedsVerifiedDevice: false }),
            );
        });

        it("offers control and asks for it", async () => {
            expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "offer", control: true });
            vm.setPadType("dualshock4");
            vm.requestControl(aliceShare);
            await vi.waitFor(() =>
                expect(vm.getSnapshot().guests[aliceShare]).toEqual({
                    kind: "requesting",
                    hostName: alice.userId,
                    control: true,
                }),
            );
            expect(queueToDevice).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    batch: [
                        expect.objectContaining({
                            payload: expect.objectContaining({ op: "request", control: true, pad_type: "dualshock4" }),
                        }),
                    ],
                }),
            );
        });

        it("turns keys, buttons, movement and the wheel into what the guest sends", () => {
            const guest = (vm as unknown as { guest: RemotePlayGuest }).guest;
            const key = vi.spyOn(guest, "deskKey");
            const button = vi.spyOn(guest, "deskButton");
            const move = vi.spyOn(guest, "deskMove");
            const wheel = vi.spyOn(guest, "deskWheel");
            vm.controlKey("KeyW", true);
            vm.controlKey("BrowserBack", true);
            expect(key.mock.calls).toEqual([[0x1a, true]]);
            vm.controlButton(2, true);
            vm.controlButton(7, true);
            expect(button.mock.calls).toEqual([[DeskButton.Right, true]]);
            // Fractions of a pixel add up rather than get lost.
            vm.controlMove(0.6, -0.6);
            vm.controlMove(0.6, -0.6);
            expect(move.mock.calls).toEqual([[1, -1]]);
            // One notch down, in pixels and in lines; then sideways.
            vm.controlWheel(0, 100, 0);
            vm.controlWheel(0, 3, 1);
            vm.controlWheel(100, 0, 0);
            expect(wheel.mock.calls).toEqual([
                [-120, 0],
                [-120, 0],
                [0, 120],
            ]);
        });
    });

    describe("a game that comes straight from its host", () => {
        beforeEach(() => {
            network.join(alice);
            create();
            call.remoteShare(alice, true);
        });

        it("is left when the user stops watching its stream, and by nothing else", () => {
            const guest = (vm as unknown as { guest: RemotePlayGuest }).guest;
            vi.spyOn(guest, "phase", "get").mockReturnValue({
                kind: "requesting",
                host: alice,
                requestId: "request",
                control: false,
            });
            const leave = vi.spyOn(guest, "leave");
            const cancel = vi.spyOn(guest, "cancel").mockImplementation(() => {});
            guest.emit(GuestEvent.Changed);
            call.streamWatching.watch(aliceShare);
            // The call losing sight of her device for a while changes nothing.
            network.members = network.members.filter((member) => !sameDevice(member, alice));
            guest.emit(GuestEvent.Changed);
            call.streamWatching.watch("@carol:example.org:CAROL");
            call.streamWatching.stopWatching("@carol:example.org:CAROL");
            expect(cancel).not.toHaveBeenCalled();
            call.streamWatching.stopWatching(aliceShare);
            expect(cancel).toHaveBeenCalledOnce();
            expect(leave).toHaveBeenCalledOnce();
        });

        it("shows its picture, and its figures, while it comes that way", () => {
            const guest = (vm as unknown as { guest: RemotePlayGuest }).guest;
            const picture = new MediaStream();
            let direct: MediaStream | null = null;
            vi.spyOn(guest, "phase", "get").mockReturnValue({
                kind: "playing",
                host: alice,
                seat: 2,
                grantId: "grant",
                status: "applying",
                roundTripMs: 6,
                controllerConnected: true,
                stalled: false,
                reconnecting: false,
                control: false,
                captured: false,
            });
            vi.spyOn(guest, "directPicture", "get").mockImplementation(() => direct);
            const stats = { ...NO_STATS, fps: 60, rttMs: 3, decodeMs: 1.1, kbps: 9000, codec: "H264" };
            vi.spyOn(guest, "directStats", "get").mockImplementation(() => (direct ? stats : null));
            const video = document.createElement("video");
            vm.attachPicture(video);
            guest.emit(GuestEvent.Changed);
            expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "playing", direct: null });
            expect(video.srcObject).toBeNull();

            expect(vm.directPictureOf(aliceShare)).toBeNull();

            direct = picture;
            guest.emit(GuestEvent.Changed);
            expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "playing", direct: stats });
            expect(video.srcObject).toBe(picture);
            // Other views of the share show it too, and only for the share it comes from.
            expect(vm.directPictureOf(aliceShare)).toBe(picture);
            expect(vm.directPictureOf("@someone:example.org:ELSE")).toBeNull();

            // The direct connection closed: back to the call's picture.
            direct = null;
            guest.emit(GuestEvent.Changed);
            expect(vm.getSnapshot().guests[aliceShare]).toMatchObject({ kind: "playing", direct: null });
            expect(video.srcObject).toBeNull();
            vm.attachPicture(null);
        });

        it("plays its sound as loud as the sharer's sound is set in the call", () => {
            const internals = vm as unknown as { guest: RemotePlayGuest; routes: Routes };
            const guest = internals.guest;
            const play = vi.spyOn(RemotePlaySound.prototype, "play");
            const setLevel = vi.spyOn(RemotePlaySound.prototype, "setLevel");
            const sound = new MediaStream();
            let direct: MediaStream | null = null;
            vi.spyOn(guest, "phase", "get").mockReturnValue({
                kind: "playing",
                host: alice,
                seat: 2,
                grantId: "grant",
                status: "applying",
                roundTripMs: 6,
                controllerConnected: true,
                stalled: false,
                reconnecting: false,
                control: false,
                captured: false,
            });
            vi.spyOn(guest, "directSound", "get").mockImplementation(() => direct);
            const identity = internals.routes.identityOf(alice)!;
            expect(identity).toBeTruthy();
            vm.setShareSound(new Map([[identity, { volume: 0.3, muted: false }]]));
            expect(setLevel).toHaveBeenLastCalledWith({ volume: 0.3, muted: false });

            direct = sound;
            guest.emit(GuestEvent.Changed);
            expect(play).toHaveBeenLastCalledWith(sound);

            // Someone else's level leaves this game's alone.
            setLevel.mockClear();
            vm.setShareSound(new Map([["someone-else", { volume: 0, muted: true }]]));
            expect(setLevel).not.toHaveBeenCalled();

            vm.setShareSound(new Map([[identity, { volume: 0.3, muted: true }]]));
            expect(setLevel).toHaveBeenLastCalledWith({ volume: 0.3, muted: true });

            direct = null;
            guest.emit(GuestEvent.Changed);
            expect(play).toHaveBeenLastCalledWith(null);
        });

        it("routes direct connections through the homeserver's relays, or the allowed fallback", () => {
            const options = (): { iceServers: RTCIceServer[] } =>
                (vm as unknown as { streamOptions: () => { iceServers: RTCIceServer[] } }).streamOptions();
            turnServers = [{ urls: ["turn:turn.example.org"], username: "u", credential: "c" }];
            expect(options().iceServers).toEqual([{ urls: ["turn:turn.example.org"], username: "u", credential: "c" }]);
            turnServers = [];
            expect(options().iceServers).toEqual([]);
            fallbackAllowed = true;
            expect(options().iceServers).toEqual([{ urls: ["stun:turn.matrix.org"] }]);
            fallbackAllowed = false;
        });
    });

    it("remembers the requested controller type across calls on this device", () => {
        create();
        expect(vm.getSnapshot().padType).toBe("xbox360");
        vm.setPadType("dualshock4");
        expect(vm.getSnapshot().padType).toBe("dualshock4");
        release();
        create();
        expect(vm.getSnapshot().padType).toBe("dualshock4");
        localStorage.removeItem("aether_remote_play_pad_type");
    });

    it("remembers who shows over a fullscreen game", () => {
        create();
        expect(vm.getSnapshot().voiceOverlay).toBe("speaking");
        vm.setVoiceOverlay("always");
        expect(vm.getSnapshot().voiceOverlay).toBe("always");
        release();
        create();
        expect(vm.getSnapshot().voiceOverlay).toBe("always");
        localStorage.removeItem("aether_remote_play_voice_overlay");
    });

    it("remembers whether games show their connection's figures", () => {
        create();
        expect(vm.getSnapshot().statsOverlay).toBe(false);
        vm.toggleStatsOverlay();
        expect(vm.getSnapshot().statsOverlay).toBe(true);
        release();
        create();
        expect(vm.getSnapshot().statsOverlay).toBe(true);
        vm.toggleStatsOverlay();
        expect(vm.getSnapshot().statsOverlay).toBe(false);
        localStorage.removeItem("aether_remote_play_stats_overlay");
    });

    it("sends games as the host sets them, remembering only settings this device can use", async () => {
        create();
        call.share(true);
        await vm.startHosting();
        const host = (vm as unknown as { host: { applySettings: () => Promise<void> } }).host;
        const applied = vi.spyOn(host, "applySettings");
        expect(vm.getSnapshot().host).toMatchObject({
            kind: "on",
            stream: { frameRate: 60, maxHeight: null, maxKbps: null, codec: null },
        });

        vm.setStreamSettings({ frameRate: 120, maxKbps: 30_000 });
        expect(applied).toHaveBeenCalledTimes(1);
        expect(vm.getSnapshot().host).toMatchObject({
            stream: { frameRate: 120, maxHeight: null, maxKbps: 30_000, codec: null },
        });
        // Values the menu never offers, and codecs this device cannot send, are not taken.
        vm.setStreamSettings({ frameRate: 1000, maxHeight: 333, codec: "NOT-A-CODEC" });
        expect(vm.getSnapshot().host).toMatchObject({
            stream: { frameRate: 60, maxHeight: null, maxKbps: 30_000, codec: null },
        });
        vm.setStreamSettings({ frameRate: 144, maxHeight: 720 });

        release();
        create();
        call.share(true);
        await vm.startHosting();
        expect(vm.getSnapshot().host).toMatchObject({
            stream: { frameRate: 144, maxHeight: 720, maxKbps: 30_000, codec: null },
        });
        localStorage.removeItem("aether_remote_play_stream");
    });

    it("is shared by every view of a call and disposed with the last", () => {
        create();
        const second = RemotePlayViewModel.acquire({ client: fakeClient(), call: call as unknown as ElementCall });
        expect(second.vm).toBe(vm);
        expect(RemotePlayViewModel.of(call as unknown as ElementCall)).toBe(vm);
        second.release();
        expect(vm.isDisposed).toBe(false);
        release();
        expect(vm.isDisposed).toBe(true);
        expect(RemotePlayViewModel.of(call as unknown as ElementCall)).toBeNull();
    });
});
