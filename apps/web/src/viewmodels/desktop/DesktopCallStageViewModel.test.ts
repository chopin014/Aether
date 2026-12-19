// @vitest-environment happy-dom

// This transport fixture needs real event subscription and cleanup.
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import { WATCH_TOGETHER_TILE_ID, type DesktopCallStageQualityState } from "@element-hq/web-shared-components";

import { DesktopCallStageViewModel } from "./DesktopCallStageViewModel";
import type {
    AetherCallPresentationBridge,
    AetherCallPresentationState,
    AetherMediaVolumeController,
    AetherParticipantMediaItem,
    AetherScreenShareMediaItem,
    AetherVideoAttachmentHandle,
} from "../../components/views/voip/AetherCallPresentationTypes";
import { CallEvent, type ElementCall } from "../../models/Call";
import SettingsStore from "../../settings/SettingsStore";
import DMRoomMap from "../../utils/DMRoomMap";
import { DesktopVoicePipeline } from "../../audio/desktop/DesktopVoicePipeline";
import MediaDeviceHandler, { MediaDeviceKindEnum } from "../../MediaDeviceHandler";
import ActiveWidgetStore, { ActiveWidgetStoreEvent } from "../../stores/ActiveWidgetStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { RichProfileStore } from "../../profile/RichProfileStore";
import * as RoomInvite from "../../RoomInvite";
import { VoiceUserPreferences, VoiceUserPreferencesEvent } from "../../audio/desktop/VoiceUserPreferences";
import { VoiceUserMenuViewModel } from "./VoiceUserMenuViewModel";
import { getServerVoiceMute, onServerVoiceMutesChanged } from "../../utils/call/serverVoiceMute";
import { StreamWatching, streamKey } from "../../utils/call/StreamWatching";
import { EngineSound } from "../../utils/call/stream-sound-mocks";

vi.mock("../../utils/call/serverVoiceMute", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../utils/call/serverVoiceMute")>()),
    getServerVoiceMute: vi.fn(() => ({ muted: false, deafened: false })),
    onServerVoiceMutesChanged: vi.fn(() => () => {}),
}));

// Nobody is muted by a moderator unless a test says so.
beforeEach(() => {
    vi.mocked(getServerVoiceMute).mockReturnValue({ muted: false, deafened: false });
});

vi.mock("../../utils/DMRoomMap", () => ({ default: { shared: vi.fn() } }));
vi.mock("../../profile/RichProfileStore", () => ({
    RichProfileStore: { forClient: vi.fn(() => ({ get: vi.fn(), subscribe: vi.fn(() => vi.fn()), request: vi.fn() })) },
}));

vi.mock("./VoiceUserMenuViewModel", () => ({
    VoiceUserMenuViewModel: vi.fn(function (this: Record<string, unknown>, props: unknown) {
        this.props = props;
        this.dispose = vi.fn();
    }),
}));

vi.mock("./SoundboardViewModel", () => ({
    SoundboardViewModel: { acquire: vi.fn(() => ({ vm: undefined, release: vi.fn() })) },
}));

/** A shared player whose activity a test can start and end. */
const watchTogether = vi.hoisted(() => {
    let active = false;
    const listeners = new Set<() => void>();
    return {
        vm: {
            getSnapshot: () => ({ active }),
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        setActive(value: boolean): void {
            active = value;
            listeners.forEach((listener) => listener());
        },
    };
});
vi.mock("./WatchTogetherViewModel", () => ({
    WatchTogetherViewModel: { acquire: vi.fn(() => ({ vm: watchTogether.vm, release: vi.fn() })) },
}));
const remotePlay = vi.hoisted(() => {
    let snapshot: { host: { kind: string } | null; requests: never[]; guests: object; shareComputer: string } = {
        host: null,
        requests: [],
        guests: {},
        shareComputer: "off",
    };
    const listeners = new Set<() => void>();
    const stopWaiting = vi.fn();
    return {
        vm: {
            getSnapshot: () => snapshot,
            setShareSound: vi.fn(),
            stopWaiting,
            hostWhenShared: vi.fn((): (() => void) => stopWaiting),
            stopHosting: vi.fn(),
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        setHost(host: { kind: string } | null): void {
            snapshot = { ...snapshot, host };
            listeners.forEach((listener) => listener());
        },
        setShareComputer(shareComputer: string): void {
            snapshot = { ...snapshot, shareComputer };
            listeners.forEach((listener) => listener());
        },
    };
});
const releaseRemotePlay = vi.hoisted(() => vi.fn());
vi.mock("./RemotePlayViewModel", () => ({
    RemotePlayViewModel: { acquire: vi.fn(() => ({ vm: remotePlay.vm, release: releaseRemotePlay })) },
}));

function createVolumeController(initialVolume = 1, initialMuted = false): AetherMediaVolumeController {
    let volume = initialVolume;
    let muted = initialMuted;
    return {
        get volume() {
            return volume;
        },
        get muted() {
            return muted;
        },
        setVolume: vi.fn((next: number) => {
            volume = next;
            muted = next === 0;
        }),
        toggleMuted: vi.fn(() => {
            muted = !muted;
        }),
    };
}

function createBridgeState(overrides: Partial<AetherCallPresentationState> = {}): AetherCallPresentationState {
    return {
        phase: "in_call",
        roomId: "!voice:example.org",
        roomName: "Lobby Voice",
        connected: true,
        reconnecting: false,
        participantCount: 2,
        localAudioEnabled: true,
        localVideoEnabled: false,
        sharingScreen: false,
        canShareScreen: true,
        keyRotationSuppressed: false,
        encrypted: true,
        fatalError: null,
        screenShareError: null,
        needsDevicePermissions: false,
        permissionError: null,
        supportsReactions: true,
        ringing: null,
        participants: [],
        screenShares: [],
        lobbyPreviewVideo: null,
        screenShareQuality: {
            resolutionHeight: 1080,
            frameRate: 30,
            maxBitrate: null,
            includeSystemAudio: true,
        },
        screenSharePolicyLimits: {
            maxResolutionHeight: null,
            maxFrameRate: null,
            maxBitrate: null,
        },
        renderAudioElement: () => null,
        ...overrides,
    };
}

function createBridge(stateOverrides: Partial<AetherCallPresentationState> = {}): AetherCallPresentationBridge {
    return {
        state: createBridgeState(stateOverrides),
        actions: {
            joinCall: vi.fn(),
            returnToLobby: vi.fn(),
            requestDevicePermissions: vi.fn(),
            toggleRaisedHand: vi.fn(),
            sendReaction: vi.fn(),
            leaveCall: vi.fn(),
            reconnect: vi.fn(),
            toggleLocalAudio: vi.fn(),
            toggleLocalVideo: vi.fn(),
            startScreenShare: vi.fn(),
            stopScreenShare: vi.fn(),
            updateScreenShareQuality: vi.fn(),
            dismissScreenShareError: vi.fn(),
        },
    };
}

const setRinging = vi.hoisted(() => vi.fn());
vi.mock("../../audio/DesktopCallRingtone", () => ({
    DesktopCallRingtone: class {
        public setRinging = setRinging;
    },
}));

describe("DesktopCallStageViewModel", () => {
    const mockClient = {
        getRoom: vi.fn().mockReturnValue(null),
        // Signed out as far as these tests go, so the stage adds no tile of its own for the user.
        getUserId: () => null,
        isUserIgnored: vi.fn().mockReturnValue(false),
        on: vi.fn(),
        off: vi.fn(),
        getHomeserverUrl: () => "https://matrix.example.org",
    } as unknown as MatrixClient;

    const mockCall = Object.assign(new EventEmitter(), {
        soundboardUserIds: new Set<string>(),
        streamWatching: new StreamWatching(),
        participants: new Map(),
        roomId: "!voice:example.org",
        setLocalLeavePending: vi.fn(),
        disconnect: vi.fn().mockResolvedValue(undefined),
        absentUsers: new Set<string>(),
        reportWaitingForMedia: vi.fn(),
        ringAgain: vi.fn(),
        widget: {
            id: "widget-1",
            roomId: "!voice:example.org",
        },
    }) as unknown as ElementCall;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.mocked(RichProfileStore.forClient).mockImplementation(
            () =>
                ({
                    get: vi.fn(),
                    subscribe: vi.fn(() => vi.fn()),
                    request: vi.fn(),
                }) as unknown as RichProfileStore,
        );
        setRinging.mockClear();
        mockCall.streamWatching.reset();
        vi.mocked(mockCall.setLocalLeavePending).mockReset();
        vi.mocked(mockCall.disconnect).mockReset().mockResolvedValue(undefined);
    });

    it("refreshes profile styling live, respects viewer settings and releases subscriptions", () => {
        const getValue = vi
            .spyOn(SettingsStore, "getValue")
            .mockImplementation((key) => key === "showProfileAppearance");
        let notify: () => void = () => {};
        const unsubscribe = vi.fn();
        const store = {
            get: vi.fn().mockReturnValue({ theme: { primary: "#161339", accent: "#652c9a" } }),
            subscribe: vi.fn((_userId: string, listener: () => void) => {
                notify = listener;
                return unsubscribe;
            }),
            request: vi.fn(),
        };
        vi.mocked(RichProfileStore.forClient).mockReturnValue(store as unknown as RichProfileStore);
        const participant = {
            id: "alice",
            userId: "@alice:example.org",
            displayName: "Alice",
        } as AetherParticipantMediaItem;
        const soundboardUsers = mockCall.soundboardUserIds as Set<string>;
        soundboardUsers.add(participant.userId);
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge: createBridge({ participants: [participant] }),
        });
        expect(vm.getSnapshot().participants[0].appearance?.theme?.primary).toBe("#161339");
        store.get.mockReturnValue({ theme: { primary: "#123456", accent: "#654321" } });
        notify();
        expect(vm.getSnapshot().participants[0].appearance?.theme?.primary).toBe("#123456");
        expect(vm.getSnapshot().participants[0].soundboardPlaying).toBe(true);
        soundboardUsers.clear();
        getValue.mockImplementation(() => false);
        notify();
        expect(vm.getSnapshot().participants[0].appearance).toBeUndefined();
        expect(unsubscribe).toHaveBeenCalledOnce();
        vm.dispose();
    });

    it("shares the call's remote play with the stage and lets it go with the stage", () => {
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge({}) });
        expect(vm.getSnapshot().remotePlay).toBe(remotePlay.vm);
        releaseRemotePlay.mockClear();
        vm.dispose();
        expect(releaseRemotePlay).toHaveBeenCalledOnce();
    });

    describe("sharing the computer", () => {
        beforeEach(() => {
            vi.mocked(remotePlay.vm.hostWhenShared).mockClear();
            vi.mocked(remotePlay.vm.stopWaiting).mockClear();
            vi.mocked(remotePlay.vm.stopHosting).mockClear();
        });

        it("starts a screen share with the computer's sound and lets others join in once it is on", async () => {
            vi.useFakeTimers();
            try {
                const bridge = createBridge({
                    screenShareQuality: {
                        resolutionHeight: 1080,
                        frameRate: 30,
                        maxBitrate: null,
                        includeSystemAudio: false,
                    },
                });
                vi.mocked(bridge.actions.startScreenShare).mockResolvedValue(undefined);
                const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
                vm.shareComputer();
                expect(remotePlay.vm.hostWhenShared).toHaveBeenCalledOnce();
                expect(bridge.actions.startScreenShare).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ includeSystemAudio: true }),
                );
                await vi.advanceTimersByTimeAsync(4_000);
                expect(remotePlay.vm.stopWaiting).not.toHaveBeenCalled();
                // A share that never shows as on does not turn a later one into a shared computer.
                await vi.advanceTimersByTimeAsync(2_000);
                expect(remotePlay.vm.stopWaiting).toHaveBeenCalledOnce();
                vm.dispose();
            } finally {
                vi.useRealTimers();
            }
        });

        it("keeps the computer's sound through later quality changes, such as the frame rate for players", async () => {
            const bridge = createBridge({
                screenShareQuality: {
                    resolutionHeight: 1080,
                    frameRate: 30,
                    maxBitrate: null,
                    includeSystemAudio: false,
                },
            });
            vi.mocked(bridge.actions.startScreenShare).mockResolvedValue(undefined);
            vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementation(async (quality) => quality as never);
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
            vm.shareComputer();
            await vm.updateScreenShareQuality({ frameRate: 60 });
            expect(bridge.actions.updateScreenShareQuality).toHaveBeenLastCalledWith(
                expect.objectContaining({ frameRate: 60, includeSystemAudio: true }),
            );
            // The share menu shows the sound as on, as it is.
            expect(vm.getSnapshot().screenShareQuality.includeSystemAudio).toBe(true);
            vm.dispose();
        });

        it("turns the sound on for a screen share that is already on without it", async () => {
            const bridge = createBridge({
                sharingScreen: true,
                screenShareQuality: {
                    resolutionHeight: 1080,
                    frameRate: 30,
                    maxBitrate: null,
                    includeSystemAudio: false,
                },
            });
            vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementation(async (quality) => quality as never);
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
            vm.shareComputer();
            await vm.updateScreenShareQuality({});
            expect(bridge.actions.updateScreenShareQuality).toHaveBeenCalledWith(
                expect.objectContaining({ includeSystemAudio: true }),
            );
            vm.dispose();
        });

        it("stops waiting when the screen share is cancelled, without an error", async () => {
            const bridge = createBridge({});
            const cancelled = Object.assign(new Error("cancelled"), { name: "ScreenShareCancelledError" });
            vi.mocked(bridge.actions.startScreenShare).mockRejectedValue(cancelled);
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
            vm.shareComputer();
            await Promise.resolve();
            await Promise.resolve();
            expect(remotePlay.vm.stopWaiting).toHaveBeenCalledOnce();
            expect(vm.getSnapshot().deviceError).toBeNull();
            vm.dispose();
        });

        it("lets others join in on a screen share that is already on", () => {
            const bridge = createBridge({ sharingScreen: true });
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
            vm.shareComputer();
            expect(remotePlay.vm.hostWhenShared).toHaveBeenCalledOnce();
            expect(bridge.actions.startScreenShare).not.toHaveBeenCalled();
            vm.dispose();
        });

        it("goes back to sharing the screen only, keeping the screen share", () => {
            const bridge = createBridge({ sharingScreen: true });
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
            vm.shareScreenOnly();
            expect(remotePlay.vm.stopHosting).toHaveBeenCalledOnce();
            expect(bridge.actions.stopScreenShare).not.toHaveBeenCalled();
            vm.dispose();
        });

        it("stops sharing the computer, screen share and all", () => {
            const bridge = createBridge({ sharingScreen: true });
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
            vm.stopSharingComputer();
            expect(remotePlay.vm.stopHosting).toHaveBeenCalledOnce();
            expect(bridge.actions.stopScreenShare).toHaveBeenCalledOnce();
            vm.dispose();
        });

        it("tells the call controls whether the computer is shared", () => {
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge({}) });
            expect(vm.getSnapshot().shareComputer).toBe("off");
            remotePlay.setShareComputer("on");
            expect(vm.getSnapshot().shareComputer).toBe("on");
            remotePlay.setShareComputer("off");
            expect(vm.getSnapshot().shareComputer).toBe("off");
            vm.dispose();
        });
    });

    it("shares at 60 frames a second while others can play, then goes back to the sharer's choice", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() =>
            expect(bridge.actions.updateScreenShareQuality).toHaveBeenLastCalledWith(
                expect.objectContaining({ frameRate: 60, resolutionHeight: 1080 }),
            ),
        );
        await vm.updateScreenShareQuality({});
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60);
        remotePlay.setHost({ kind: "off" });
        await vi.waitFor(() =>
            expect(bridge.actions.updateScreenShareQuality).toHaveBeenLastCalledWith(
                expect.objectContaining({ frameRate: 30 }),
            ),
        );
        remotePlay.setHost(null);
        vm.dispose();
    });

    it("goes back to the sharer's frame rate when hosting stops while 60 is still being applied", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        let confirm!: () => void;
        vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementationOnce(
            () => new Promise((resolve) => (confirm = () => resolve(undefined))),
        );
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(bridge.actions.updateScreenShareQuality).toHaveBeenCalledOnce());
        remotePlay.setHost({ kind: "off" });
        confirm();
        await vm.updateScreenShareQuality({});
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(30);
        remotePlay.setHost(null);
        vm.dispose();
    });

    it("keeps a frame rate the sharer picks while others play", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        await vm.updateScreenShareQuality({ frameRate: 15 });
        remotePlay.setHost({ kind: "off" });
        await vm.updateScreenShareQuality({});
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(15);
        expect(bridge.actions.updateScreenShareQuality).toHaveBeenLastCalledWith(
            expect.objectContaining({ frameRate: 15 }),
        );
        remotePlay.setHost(null);
        vm.dispose();
    });

    it("keeps a frame rate picked for a restarted share while others played", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        await vm.updateScreenShareQuality({});
        // The share restarts through the source picker, which saves the rate chosen there.
        DesktopVoicePipeline.instance.setScreenShareQuality({ frameRate: 15 });
        const calls = vi.mocked(bridge.actions.updateScreenShareQuality).mock.calls.length;
        remotePlay.setHost(null);
        await (vm as unknown as { qualityUpdate: Promise<void> }).qualityUpdate;
        expect(vi.mocked(bridge.actions.updateScreenShareQuality).mock.calls.slice(calls)).toEqual([]);
        expect(DesktopVoicePipeline.instance.getScreenShareQuality().frameRate).toBe(15);
        vm.dispose();
    });

    it("does not save over a rate picked while one of its own changes was on its way", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        await vm.updateScreenShareQuality({});
        let confirm!: (quality: DesktopCallStageQualityState) => void;
        vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementationOnce(
            () => new Promise((resolve) => (confirm = resolve)),
        );
        const pending = vm.updateScreenShareQuality({ includeSystemAudio: true });
        await vi.waitFor(() => expect(confirm).toBeDefined());
        // The share restarts through the source picker meanwhile, which saves its own rate.
        DesktopVoicePipeline.instance.setScreenShareQuality({ frameRate: 15 });
        confirm({ resolutionHeight: 1080, frameRate: 15, maxBitrate: null, includeSystemAudio: true });
        await pending;
        const calls = vi.mocked(bridge.actions.updateScreenShareQuality).mock.calls.length;
        remotePlay.setHost(null);
        await (vm as unknown as { qualityUpdate: Promise<void> }).qualityUpdate;
        expect(vi.mocked(bridge.actions.updateScreenShareQuality).mock.calls.slice(calls)).toEqual([]);
        vm.dispose();
    });

    it("leaves the sharer's own rate saved when the stage goes while others play", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        await vm.updateScreenShareQuality({});
        const save = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        vm.dispose();
        expect(save).toHaveBeenLastCalledWith({ frameRate: 30 });
        remotePlay.setHost(null);
    });

    it("still saves the sharer's own rate when the stage goes while putting it back", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        await vm.updateScreenShareQuality({});
        let confirm!: (quality: DesktopCallStageQualityState) => void;
        vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementationOnce(
            () => new Promise((resolve) => (confirm = resolve)),
        );
        remotePlay.setHost({ kind: "off" });
        await vi.waitFor(() => expect(confirm).toBeDefined());
        const save = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        vm.dispose();
        confirm({ resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false });
        expect(save).toHaveBeenLastCalledWith({ frameRate: 30 });
        remotePlay.setHost(null);
    });

    it("saves the sharer's own rate for the next share when the engine refuses to put it back", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        await vm.updateScreenShareQuality({});
        // The share is stopping: the engine can no longer change its sender.
        vi.mocked(bridge.actions.updateScreenShareQuality).mockRejectedValueOnce(new Error("sender gone"));
        const save = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        remotePlay.setHost({ kind: "off" });
        await vi.waitFor(() => expect(save).toHaveBeenCalled());
        await (vm as unknown as { qualityUpdate: Promise<void> }).qualityUpdate;
        expect(save).toHaveBeenLastCalledWith({ frameRate: 30 });
        vm.dispose();
        remotePlay.setHost(null);
    });

    it("builds the next change on a rate picked elsewhere, not on an older answer", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        let confirm!: (quality: DesktopCallStageQualityState) => void;
        vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementationOnce(
            () => new Promise((resolve) => (confirm = resolve)),
        );
        const pending = vm.updateScreenShareQuality({ frameRate: 60 });
        await vi.waitFor(() => expect(confirm).toBeDefined());
        // The share restarts through the source picker meanwhile, which saves its own rate.
        DesktopVoicePipeline.instance.setScreenShareQuality({ frameRate: 15 });
        confirm({ resolutionHeight: 1080, frameRate: 60, maxBitrate: null, includeSystemAudio: false });
        await pending;
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(15);
        // The engine still reports the older rate while it applies the new one.
        vm.setBridge({
            ...bridge,
            state: {
                ...bridge.state,
                screenShareQuality: {
                    resolutionHeight: 1080,
                    frameRate: 60,
                    maxBitrate: null,
                    includeSystemAudio: false,
                },
            },
        });
        await vm.updateScreenShareQuality({ resolutionHeight: 720 });
        expect(vi.mocked(bridge.actions.updateScreenShareQuality)).toHaveBeenLastCalledWith(
            expect.objectContaining({ frameRate: 15, resolutionHeight: 720 }),
        );
        vm.dispose();
    });

    it("keeps the hosting rate when the source picker of a restarted share chose that same rate", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        await vm.updateScreenShareQuality({});
        DesktopVoicePipeline.instance.setScreenShareQuality({ frameRate: 60 });
        const calls = vi.mocked(bridge.actions.updateScreenShareQuality).mock.calls.length;
        remotePlay.setHost(null);
        await (vm as unknown as { qualityUpdate: Promise<void> }).qualityUpdate;
        // Nothing puts the old rate back over the one chosen.
        expect(vi.mocked(bridge.actions.updateScreenShareQuality).mock.calls.slice(calls)).toEqual([]);
        vm.dispose();
    });

    it("puts the sharer's frame rate back when the share itself stops", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: { resolutionHeight: 1080, frameRate: 30, maxBitrate: null, includeSystemAudio: false },
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        remotePlay.setHost({ kind: "on" });
        await vi.waitFor(() => expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60));
        vm.setBridge({
            ...bridge,
            state: { ...bridge.state, sharingScreen: false, screenShareQuality: vm.getSnapshot().screenShareQuality },
        });
        remotePlay.setHost(null);
        await vm.updateScreenShareQuality({});
        expect(bridge.actions.updateScreenShareQuality).toHaveBeenLastCalledWith(
            expect.objectContaining({ frameRate: 30 }),
        );
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(30);
        vm.dispose();
    });

    it("does not load ignored profiles and unsubscribes when a participant leaves", () => {
        vi.spyOn(SettingsStore, "getValue").mockImplementation((key) => key === "showProfileAppearance");
        vi.mocked(mockClient.isUserIgnored).mockImplementation((userId) => userId === "@ignored:example.org");
        const unsubscribe = vi.fn();
        const store = { get: vi.fn(), subscribe: vi.fn(() => unsubscribe), request: vi.fn() };
        vi.mocked(RichProfileStore.forClient).mockReturnValue(store as unknown as RichProfileStore);
        const participants = ["@alice:example.org", "@ignored:example.org"].map(
            (userId) =>
                ({
                    id: userId,
                    userId,
                    displayName: userId,
                }) as AetherParticipantMediaItem,
        );
        const bridge = createBridge({ participants });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        vm.setBridge(bridge);
        expect(store.request).toHaveBeenCalledExactlyOnceWith("@alice:example.org");
        vm.setBridge(createBridge());
        expect(unsubscribe).toHaveBeenCalledOnce();
        vm.dispose();
    });

    it("rings the other people in a conversation until they join, decline or the ringing times out", () => {
        const member = (userId: string, name: string, membership: string, avatar?: string) => ({
            userId,
            name,
            membership,
            getMxcAvatarUrl: () => avatar,
        });
        const room = {
            isElementVideoRoom: () => false,
            isCallRoom: () => false,
            getMembers: () => [
                member("@me:example.org", "Me", "join"),
                member("@bob:example.org", "Bob", "join", "mxc://example.org/bob"),
                member("@carol:example.org", "carol", "invite"),
                member("@dave:example.org", "Dave", "leave"),
            ],
        };
        const client = {
            ...mockClient,
            getRoom: vi.fn().mockReturnValue(room),
            getUserId: () => "@me:example.org",
            mxcUrlToHttp: (mxc: string) => mxc.replace("mxc://", "https://matrix.example.org/thumbnail/"),
        } as unknown as MatrixClient;
        const me = { id: "p-me", userId: "@me:example.org", displayName: "Me", local: true };
        const vm = new DesktopCallStageViewModel({
            client,
            call: mockCall,
            bridge: createBridge({
                ringing: "ringing",
                participants: [me as AetherParticipantMediaItem],
            }),
        });
        expect(setRinging).not.toHaveBeenCalled();
        vm.startRingtone();
        expect(setRinging).toHaveBeenLastCalledWith(true);
        expect(vm.getSnapshot().callees).toEqual([
            {
                userId: "@bob:example.org",
                displayName: "Bob",
                avatarUrl: expect.stringContaining("bob"),
                initialLetter: "B",
                ringing: true,
            },
            {
                userId: "@carol:example.org",
                displayName: "carol",
                avatarUrl: undefined,
                initialLetter: "C",
                ringing: true,
            },
        ]);

        // Bob answers: he becomes a participant and the call stops ringing him.
        const bob = { id: "p-bob", userId: "@bob:example.org", displayName: "Bob", local: false };
        vm.setBridge(createBridge({ ringing: "ringing", participants: [me, bob] as AetherParticipantMediaItem[] }));
        expect(vm.getSnapshot().callees.map((callee) => callee.userId)).toEqual(["@carol:example.org"]);

        vm.setBridge(createBridge({ ringing: "timeout", participants: [me, bob] as AetherParticipantMediaItem[] }));
        expect(vm.getSnapshot().callees).toEqual([]);
        expect(setRinging).toHaveBeenLastCalledWith(false);
        vm.dispose();
        expect(setRinging).toHaveBeenLastCalledWith(false);
    });

    describe("where Aether rings the other person itself", () => {
        const member = (userId: string, name: string) => ({
            userId,
            name,
            membership: "join",
            getMxcAvatarUrl: () => undefined,
        });
        const room = {
            isElementVideoRoom: () => false,
            isCallRoom: () => false,
            getMembers: () => [member("@me:example.org", "Me"), member("@bob:example.org", "Bob")],
            getMember: (userId: string) => (userId === "@me:example.org" ? member(userId, "Me") : null),
        };
        const client = {
            ...mockClient,
            getRoom: vi.fn().mockReturnValue(room),
            getUserId: () => "@me:example.org",
        } as unknown as MatrixClient;
        const me = { id: "p-me", userId: "@me:example.org", displayName: "Me", local: true, waitingForMedia: false };
        const ghost = {
            id: "p-bob",
            userId: "@bob:example.org",
            displayName: "Bob",
            local: false,
            waitingForMedia: true,
        };
        const call = Object.assign(new EventEmitter(), {
            soundboardUserIds: new Set<string>(),
            streamWatching: new StreamWatching(),
            roomId: "!dm:example.org",
            setLocalLeavePending: vi.fn(),
            disconnect: vi.fn().mockResolvedValue(undefined),
            widget: { id: "widget-dm", roomId: "!dm:example.org" },
            participants: new Map(),
            outgoingRing: null as string | null,
            absentUsers: new Set<string>(),
            reportWaitingForMedia: vi.fn(),
            ringAgain: vi.fn(),
        });

        afterEach(() => {
            call.outgoingRing = null;
            call.absentUsers = new Set();
        });

        it("follows the call's own ringing, and offers to ring again once it stops", () => {
            call.outgoingRing = "ringing";
            const vm = new DesktopCallStageViewModel({
                client,
                call: call as unknown as ElementCall,
                bridge: createBridge({ participants: [me as AetherParticipantMediaItem] }),
            });
            vm.startRingtone();
            expect(setRinging).toHaveBeenLastCalledWith(true);
            expect(vm.getSnapshot()).toMatchObject({
                ringing: "ringing",
                callees: [{ userId: "@bob:example.org", ringing: true }],
            });

            call.outgoingRing = "decline";
            call.emit(CallEvent.OutgoingRing, "decline");
            expect(setRinging).toHaveBeenLastCalledWith(false);
            expect(vm.getSnapshot()).toMatchObject({
                ringing: "decline",
                callees: [{ userId: "@bob:example.org", ringing: false }],
            });
            vm.ringAgain();
            expect(call.ringAgain).toHaveBeenCalledOnce();
            vm.dispose();
        });

        it("reports who has no media and shows them as not in the call once the call says they are absent", () => {
            const vm = new DesktopCallStageViewModel({
                client,
                call: call as unknown as ElementCall,
                bridge: createBridge({ participants: [me, ghost] as AetherParticipantMediaItem[] }),
            });
            vm.setBridge(createBridge({ participants: [me, ghost] as AetherParticipantMediaItem[] }));
            expect(call.reportWaitingForMedia).toHaveBeenLastCalledWith(new Set(["@bob:example.org"]), new Set());

            call.absentUsers = new Set(["@bob:example.org"]);
            call.emit(CallEvent.OutgoingRing, null);
            expect(vm.getSnapshot().participants.map((p) => p.userId)).toEqual(["@me:example.org"]);
            expect(vm.getSnapshot().callees).toMatchObject([{ userId: "@bob:example.org", ringing: false }]);

            // While this device's own media is not connected, nothing can be told.
            call.reportWaitingForMedia.mockClear();
            vm.setBridge(createBridge({ connected: false, participants: [me, ghost] as AetherParticipantMediaItem[] }));
            expect(call.reportWaitingForMedia).toHaveBeenLastCalledWith(null);
            vm.dispose();
        });

        it("hides a device without media of someone who is in the call from another one", () => {
            const bob = { ...ghost, id: "p-bob-2", waitingForMedia: false };
            const vm = new DesktopCallStageViewModel({
                client,
                call: call as unknown as ElementCall,
                bridge: createBridge({ participants: [me, ghost, bob] as AetherParticipantMediaItem[] }),
            });
            vm.setBridge(createBridge({ participants: [me, ghost, bob] as AetherParticipantMediaItem[] }));
            expect(vm.getSnapshot().participants.map((p) => p.id)).toEqual(["p-me", "p-bob-2"]);
            expect(call.reportWaitingForMedia).toHaveBeenLastCalledWith(new Set(), new Set(["@bob:example.org"]));
            vm.dispose();
        });
    });

    describe("while joining", () => {
        const me = { userId: "@me:example.org", name: "Me", getMxcAvatarUrl: () => undefined };
        const bob = { userId: "@bob:example.org", name: "Bob", membership: "join", getMxcAvatarUrl: () => undefined };
        const clientFor = (room: object): MatrixClient =>
            ({
                ...mockClient,
                getRoom: vi.fn().mockReturnValue(room),
                getUserId: () => "@me:example.org",
            }) as unknown as MatrixClient;
        const asked = (requested: boolean): ElementCall =>
            Object.assign(mockCall, { joinRequested: requested, participants: new Map() });
        afterEach(() => {
            Object.assign(mockCall, { joinRequested: undefined, participants: new Map() });
            vi.mocked(DMRoomMap.shared).mockReset();
        });

        it("shows a join that was asked for as joining, with the user's tile, instead of the lobby", () => {
            const room = { isElementVideoRoom: () => false, isCallRoom: () => true, getMember: () => me };
            const vm = new DesktopCallStageViewModel({
                client: clientFor(room),
                call: asked(true),
                bridge: createBridge({ phase: "lobby" }),
            });
            expect(vm.getSnapshot().phase).toBe("joining");
            expect(vm.getSnapshot().participants).toEqual([
                expect.objectContaining({ userId: "@me:example.org", local: true, waitingForMedia: true }),
            ]);
            // Element Call's own tiles replace the stand-in as soon as it reports them.
            const own = { id: "p-me", userId: "@me:example.org", displayName: "Me", local: true };
            vm.setBridge(createBridge({ phase: "in_call", participants: [own as AetherParticipantMediaItem] }));
            expect(vm.getSnapshot().participants.map((tile) => tile.id)).toEqual(["p-me"]);
            vm.dispose();
        });

        it("keeps the user's own tile, as the same tile, while Element Call reports nobody for a moment", () => {
            vi.mocked(DMRoomMap.shared).mockReturnValue({
                getUserIdForRoomId: () => "@bob:example.org",
            } as unknown as DMRoomMap);
            const room = {
                isElementVideoRoom: () => false,
                isCallRoom: () => false,
                getMember: () => me,
                getMembers: () => [{ ...me, membership: "join" }, bob],
            };
            const vm = new DesktopCallStageViewModel({
                client: clientFor(room),
                call: asked(true),
                bridge: createBridge({ phase: "joining" }),
            });
            // In the call with nobody reported yet, as Element Call is between joining and its media.
            vm.setBridge(createBridge({ phase: "in_call", ringing: "ringing", participants: [] }));
            expect(vm.getSnapshot().participants).toEqual([
                expect.objectContaining({ userId: "@me:example.org", local: true }),
            ]);
            const own = { id: "p-me", userId: "@me:example.org", displayName: "Me", local: true };
            vm.setBridge(
                createBridge({
                    phase: "in_call",
                    ringing: "ringing",
                    participants: [own as AetherParticipantMediaItem],
                }),
            );
            vm.setBridge(createBridge({ phase: "in_call", ringing: "ringing", participants: [] }));
            // The stand-in takes the tile Element Call gave the user, so the tile stays rather than being redrawn.
            expect(vm.getSnapshot().participants.map((tile) => tile.id)).toEqual(["p-me"]);
            expect(vm.getSnapshot().callees.map((callee) => callee.userId)).toEqual(["@bob:example.org"]);
            vm.dispose();
        });

        it("keeps the lobby for someone who has not asked to join", () => {
            const room = { isElementVideoRoom: () => false, isCallRoom: () => true, getMember: () => me };
            const vm = new DesktopCallStageViewModel({
                client: clientFor(room),
                call: asked(false),
                bridge: createBridge({ phase: "lobby" }),
            });
            expect(vm.getSnapshot().phase).toBe("lobby");
            expect(vm.getSnapshot().participants).toEqual([]);
            vm.dispose();
        });

        it("shows the person being called in a conversation from the click until the ringing is reported", () => {
            vi.mocked(DMRoomMap.shared).mockReturnValue({
                getUserIdForRoomId: () => "@bob:example.org",
            } as unknown as DMRoomMap);
            const room = {
                isElementVideoRoom: () => false,
                isCallRoom: () => false,
                getMember: () => me,
                getMembers: () => [{ ...me, membership: "join" }, bob],
            };
            const vm = new DesktopCallStageViewModel({
                client: clientFor(room),
                call: asked(true),
                bridge: createBridge({ phase: "joining" }),
            });
            expect(vm.getSnapshot().callees.map((callee) => callee.userId)).toEqual(["@bob:example.org"]);
            // Element Call joins a moment before it reports ringing: Bob stays on screen in between.
            const own = { id: "p-me", userId: "@me:example.org", displayName: "Me", local: true };
            vm.setBridge(createBridge({ phase: "in_call", participants: [own as AetherParticipantMediaItem] }));
            expect(vm.getSnapshot().callees.map((callee) => callee.userId)).toEqual(["@bob:example.org"]);
            // Once the ringing has an outcome, it decides.
            vm.setBridge(
                createBridge({
                    phase: "in_call",
                    ringing: "decline",
                    participants: [own as AetherParticipantMediaItem],
                }),
            );
            expect(vm.getSnapshot().callees).toEqual([]);
            vm.setBridge(createBridge({ phase: "in_call", participants: [own as AetherParticipantMediaItem] }));
            expect(vm.getSnapshot().callees).toEqual([]);
            vm.dispose();
        });

        it("plays the ringback from the click, while the call still joins, and stops it with the ringing", () => {
            vi.mocked(DMRoomMap.shared).mockReturnValue({
                getUserIdForRoomId: () => "@bob:example.org",
            } as unknown as DMRoomMap);
            const room = {
                isElementVideoRoom: () => false,
                isCallRoom: () => false,
                getMember: () => me,
                getMembers: () => [{ ...me, membership: "join" }, bob],
            };
            setRinging.mockClear();
            const vm = new DesktopCallStageViewModel({
                client: clientFor(room),
                call: asked(true),
                bridge: createBridge({ phase: "joining" }),
            });
            vm.startRingtone();
            expect(setRinging).toHaveBeenLastCalledWith(true);
            const own = { id: "p-me", userId: "@me:example.org", displayName: "Me", local: true };
            vm.setBridge(createBridge({ phase: "in_call", participants: [own as AetherParticipantMediaItem] }));
            expect(setRinging).toHaveBeenLastCalledWith(true);
            vm.setBridge(
                createBridge({
                    phase: "in_call",
                    ringing: "decline",
                    participants: [own as AetherParticipantMediaItem],
                }),
            );
            expect(setRinging).toHaveBeenLastCalledWith(false);
            vm.dispose();
        });
    });

    it("waits for device changes, reports failure, and ignores a late failure after disposal", async () => {
        const enumerate = vi.spyOn(MediaDeviceHandler, "getDevices").mockResolvedValue(undefined);
        let rejectChange!: (reason: Error) => void;
        const change = vi.spyOn(MediaDeviceHandler.instance, "setAudioInput").mockImplementation(
            () =>
                new Promise<void>((_resolve, reject) => {
                    rejectChange = reject;
                }),
        );
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
        enumerate.mockClear();

        const pending = vm.selectAudioInput("headset");
        expect(enumerate).not.toHaveBeenCalled();
        rejectChange(new Error("Microphone disconnected"));
        await pending;
        expect(vm.getSnapshot().deviceError).toBe("Microphone disconnected");
        vm.dismissDeviceError();
        expect(vm.getSnapshot().deviceError).toBeNull();

        change.mockResolvedValueOnce(undefined);
        await vm.selectAudioInput("default");
        expect(enumerate).toHaveBeenCalledTimes(1);

        const late = vm.selectAudioInput("removed");
        vm.dispose();
        rejectChange(new Error("Late device failure"));
        await late;
        expect(vm.getSnapshot().deviceError).toBeNull();
    });

    it("plays each remote person as this user chose for them on this device, up to 200%", () => {
        const preferences = VoiceUserPreferences.instance;
        let chosen = { volume: 1.5, muted: false, soundboardMuted: false, videoDisabled: false };
        vi.spyOn(preferences, "get").mockImplementation(() => chosen);
        vi.spyOn(preferences, "effectiveVolume").mockImplementation(() => (chosen.muted ? 0 : chosen.volume));
        const controller = createVolumeController(1, false);
        const video: AetherVideoAttachmentHandle = { attach: vi.fn(), detach: vi.fn() };
        const bob: AetherParticipantMediaItem = {
            id: "bob",
            userId: "@bob:example.org",
            displayName: "Bob",
            local: false,
            speaking: false,
            audioEnabled: true,
            videoEnabled: true,
            deafened: false,
            mirror: false,
            waitingForMedia: false,
            unencryptedWarning: false,
            encryptionStatus: "okay",
            handRaisedAt: null,
            reactionEmoji: null,
            video,
            microphoneVolume: controller,
        };
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge: createBridge({ participants: [bob] }),
        });
        expect(controller.setVolume).toHaveBeenCalledExactlyOnceWith(1.5);

        // A rebuilt bridge that already plays the chosen volume is left alone.
        vm.setBridge(createBridge({ participants: [{ ...bob }] }));
        expect(controller.setVolume).toHaveBeenCalledOnce();
        expect(vm.getSnapshot().participants[0]).toMatchObject({ locallyMuted: false, videoEnabled: true, video });

        chosen = { ...chosen, muted: true, videoDisabled: true };
        preferences.emit(VoiceUserPreferencesEvent.Changed);
        expect(controller.setVolume).toHaveBeenLastCalledWith(0);
        expect(vm.getSnapshot().participants[0]).toMatchObject({
            locallyMuted: true,
            videoEnabled: false,
            video: null,
        });

        vm.dispose();
        chosen = { ...chosen, muted: false };
        preferences.emit(VoiceUserPreferencesEvent.Changed);
        expect(controller.setVolume).toHaveBeenCalledTimes(2);
    });

    it("does not play someone a moderator muted, whatever their own app does", () => {
        vi.spyOn(VoiceUserPreferences.instance, "effectiveVolume").mockReturnValue(1);
        vi.mocked(getServerVoiceMute).mockReturnValue({ muted: true, deafened: false });
        const controller = createVolumeController(1, false);
        const bob = {
            id: "bob",
            userId: "@bob:example.org",
            displayName: "Bob",
            local: false,
            speaking: true,
            audioEnabled: true,
            videoEnabled: false,
            deafened: false,
            mirror: false,
            waitingForMedia: false,
            unencryptedWarning: false,
            encryptionStatus: "okay",
            handRaisedAt: null,
            reactionEmoji: null,
            video: null,
            microphoneVolume: controller,
        } as AetherParticipantMediaItem;
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge: createBridge({ participants: [bob] }),
        });
        expect(controller.setVolume).toHaveBeenLastCalledWith(0);
        expect(getServerVoiceMute).toHaveBeenCalledWith(mockClient, mockCall.roomId, "@bob:example.org");

        // The moderator lifts the mute.
        vi.mocked(getServerVoiceMute).mockReturnValue({ muted: false, deafened: false });
        const [, onChanged] = vi.mocked(onServerVoiceMutesChanged).mock.lastCall!;
        onChanged();
        expect(controller.setVolume).toHaveBeenLastCalledWith(1);
        vm.dispose();
    });

    it("opens a person's menu for their tile and closes it with other menus", () => {
        const bob = {
            id: "p-bob",
            userId: "@bob:example.org",
            displayName: "Bob",
            local: false,
            speaking: false,
            audioEnabled: true,
            videoEnabled: false,
            deafened: false,
            mirror: false,
            waitingForMedia: false,
            unencryptedWarning: false,
            encryptionStatus: "okay" as const,
            handRaisedAt: null,
            reactionEmoji: null,
            video: null,
            microphoneVolume: null,
        };
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge: createBridge({ participants: [bob] }),
        });
        vm.setOpenTileMenuId("p-bob");
        const menu = vm.getSnapshot().participantMenu as unknown as { props: { userId: string }; dispose: () => void };
        expect(vi.mocked(VoiceUserMenuViewModel)).toHaveBeenLastCalledWith(
            expect.objectContaining({ userId: "@bob:example.org" }),
        );
        expect(menu.props.userId).toBe("@bob:example.org");
        expect(vm.getSnapshot().openTileMenuId).toBe("p-bob");

        vm.setActiveMenu("mic");
        expect(menu.dispose).toHaveBeenCalledOnce();
        expect(vm.getSnapshot().participantMenu).toBeNull();

        // A screen share's tile keeps its own volume popover rather than a person's menu.
        vm.setOpenTileMenuId("s-bob");
        expect(vm.getSnapshot().participantMenu).toBeNull();
        vm.dispose();
    });

    it("previews the people already in the call in the lobby", () => {
        const member = (userId: string, name: string): unknown => ({ userId, name, getMxcAvatarUrl: () => null });
        const participants = mockCall.participants as Map<unknown, Set<string>>;
        participants.set(member("@zed:example.org", "Zed"), new Set(["A"]));
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
        expect(vm.getSnapshot().lobbyParticipants).toEqual([
            { userId: "@zed:example.org", displayName: "Zed", avatarUrl: undefined, initialLetter: "Z" },
        ]);
        participants.set(member("@amy:example.org", "Amy"), new Set(["B"]));
        mockCall.emit(CallEvent.Participants, mockCall.participants, new Map());
        expect(vm.getSnapshot().lobbyParticipants.map((person) => person.displayName)).toEqual(["Amy", "Zed"]);
        participants.clear();
        vm.dispose();
    });

    it("preserves participant and screenShare encryptionStatus and stable video handles across bridge updates", () => {
        const stableVideoHandle: AetherVideoAttachmentHandle = {
            attach: vi.fn(),
            detach: vi.fn(),
        };
        const participant: AetherParticipantMediaItem = {
            id: "p-bob",
            userId: "@bob:example.org",
            displayName: "Bob",
            local: false,
            speaking: false,
            audioEnabled: true,
            videoEnabled: true,
            deafened: false,
            mirror: false,
            waitingForMedia: false,
            unencryptedWarning: false,
            encryptionStatus: "key_missing",
            handRaisedAt: null,
            reactionEmoji: null,
            video: stableVideoHandle,
            microphoneVolume: createVolumeController(1, false),
        };
        const share: AetherScreenShareMediaItem = {
            id: "s-bob",
            userId: "@bob:example.org",
            displayName: "Bob",
            local: false,
            videoEnabled: true,
            audioEnabled: true,
            unencryptedWarning: false,
            encryptionStatus: "key_invalid",
            video: stableVideoHandle,
            streamAudioVolume: createVolumeController(0.8, false),
        };

        const bridge1 = createBridge({
            participants: [participant],
            screenShares: [share],
        });
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge: bridge1,
        });

        expect(vm.getSnapshot().participants[0].encryptionStatus).toBe("key_missing");
        expect(vm.getSnapshot().screenShares[0].encryptionStatus).toBe("key_invalid");
        expect(vm.getSnapshot().participants[0].video).toBe(stableVideoHandle);

        // Simulate speaking state flip on bridge update
        const bridge2 = createBridge({
            participants: [{ ...participant, speaking: true }],
            screenShares: [share],
        });
        vm.setBridge(bridge2);

        expect(vm.getSnapshot().participants[0].speaking).toBe(true);
        expect(vm.getSnapshot().participants[0].video).toBe(stableVideoHandle);
        expect(vm.getSnapshot().participants[0].encryptionStatus).toBe("key_missing");
        const soundboardUsers = mockCall.soundboardUserIds as Set<string>;
        soundboardUsers.add(participant.userId);
        mockCall.emit(CallEvent.SoundboardUsers);
        expect(vm.getSnapshot().participants[0].soundboardPlaying).toBe(true);
        expect(vm.getSnapshot().participants[0].video).toBe(stableVideoHandle);
        soundboardUsers.clear();
        mockCall.emit(CallEvent.SoundboardUsers);
        expect(vm.getSnapshot().participants[0].soundboardPlaying).toBeUndefined();
        const listeners = mockCall.listenerCount(CallEvent.SoundboardUsers);
        vm.dispose();
        expect(mockCall.listenerCount(CallEvent.SoundboardUsers)).toBe(listeners - 1);
    });

    it("controls remote screen share audio volume independently of participant microphone volume", () => {
        const micVol = createVolumeController(1, false);
        const streamVol = createVolumeController(1, false);
        const participant: AetherParticipantMediaItem = {
            id: "p-bob",
            userId: "@bob:example.org",
            displayName: "Bob",
            local: false,
            speaking: false,
            audioEnabled: true,
            videoEnabled: false,
            deafened: false,
            mirror: false,
            waitingForMedia: false,
            unencryptedWarning: false,
            encryptionStatus: "okay",
            handRaisedAt: null,
            reactionEmoji: null,
            video: null,
            microphoneVolume: micVol,
        };
        const share: AetherScreenShareMediaItem = {
            id: "s-bob",
            userId: "@bob:example.org",
            identity: "bob-media",
            displayName: "Bob",
            local: false,
            videoEnabled: true,
            audioEnabled: true,
            unencryptedWarning: false,
            encryptionStatus: "okay",
            video: null,
            streamAudioVolume: streamVol,
        };

        // The user watches Bob's stream, so its sound plays.
        mockCall.streamWatching.watch(streamKey(share));
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge: createBridge({ participants: [participant], screenShares: [share] }),
        });

        // A game straight from Bob plays as loud as his share's sound is set here.
        const levels = (): unknown => vi.mocked(remotePlay.vm.setShareSound).mock.lastCall?.[0];
        expect(levels()).toEqual(new Map([["bob-media", { volume: 1, muted: false }]]));
        vm.setScreenShareAudioVolume("s-bob", 35);
        expect(levels()).toEqual(new Map([["bob-media", { volume: 0.35, muted: false }]]));
        expect(streamVol.setVolume).toHaveBeenCalledWith(0.35);
        expect(micVol.setVolume).not.toHaveBeenCalled();
        expect(vm.getSnapshot().screenShares[0].streamAudioVolumePercent).toBe(35);

        vm.toggleScreenShareAudioMuted("s-bob");
        expect(levels()).toEqual(new Map([["bob-media", { volume: 0.35, muted: true }]]));
        expect(streamVol.toggleMuted).toHaveBeenCalledTimes(1);
        expect(micVol.toggleMuted).not.toHaveBeenCalled();

        // A stream can also be played louder than it arrives, up to twice as loud.
        vm.setScreenShareAudioVolume("s-bob", 250);
        expect(streamVol.setVolume).toHaveBeenLastCalledWith(2);
        expect(vm.getSnapshot().screenShares[0].streamAudioVolumePercent).toBe(200);
        expect(micVol.setVolume).not.toHaveBeenCalled();

        vm.dispose();
    });

    it("clears desktopDeafened when unmuting local audio while deafened", () => {
        vi.spyOn(SettingsStore, "getValue").mockImplementation((setting: string) => setting === "desktopDeafened");
        const setValueSpy = vi.spyOn(SettingsStore, "setValue").mockResolvedValue(undefined);

        const bridge = createBridge({ localAudioEnabled: false });
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge,
        });

        vm.toggleLocalAudio();
        expect(setValueSpy).toHaveBeenCalledWith("desktopDeafened", null, expect.anything(), false);
        expect(bridge.actions.toggleLocalAudio).toHaveBeenCalledTimes(1);
        vm.dispose();
    });

    it("syncs screenShareQuality updates with DesktopVoicePipeline and bridge actions", async () => {
        const pipelineSpy = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        const bridge = createBridge();
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge,
        });

        await vm.updateScreenShareQuality({ resolutionHeight: 1440, frameRate: 60 });
        expect(pipelineSpy).toHaveBeenCalledWith(expect.objectContaining({ resolutionHeight: 1440, frameRate: 60 }));
        expect(bridge.actions.updateScreenShareQuality).toHaveBeenCalledWith(
            expect.objectContaining({
                resolutionHeight: 1440,
                frameRate: 60,
            }),
        );
        expect(vm.getSnapshot().screenShareQuality.resolutionHeight).toBe(1440);
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(60);
        vm.dispose();
    });
    it("retains applied quality and reports an engine failure instead of committing the requested value", async () => {
        const bridge = createBridge();
        vi.mocked(bridge.actions.updateScreenShareQuality).mockRejectedValue(new Error("Encoder rejected setting"));
        const pipeline = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        await vm.updateScreenShareQuality({ frameRate: 15 });
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(30);
        expect(vm.getSnapshot().deviceError).toBe("Encoder rejected setting");
        expect(pipeline).not.toHaveBeenCalled();
        vm.dispose();
    });

    it("does not commit audio or show an error when its source picker is cancelled", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: {
                resolutionHeight: 1080,
                frameRate: 30,
                maxBitrate: null,
                includeSystemAudio: false,
            },
        });
        vi.mocked(bridge.actions.updateScreenShareQuality).mockRejectedValue(
            new DOMException("Cancelled", "ScreenShareCancelledError"),
        );
        const pipeline = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });

        await vm.updateScreenShareQuality({ includeSystemAudio: true });

        expect(vm.getSnapshot().screenShareQuality.includeSystemAudio).toBe(false);
        expect(vm.getSnapshot().deviceError).toBeNull();
        expect(pipeline).not.toHaveBeenCalled();
        vm.dispose();
    });

    it("reports an aborted publication instead of treating it as picker cancellation", async () => {
        const bridge = createBridge();
        vi.mocked(bridge.actions.updateScreenShareQuality).mockRejectedValue(
            new DOMException("Publication aborted", "AbortError"),
        );
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        const previous = vm.getSnapshot().screenShareQuality;

        await vm.updateScreenShareQuality({ includeSystemAudio: true });

        expect(vm.getSnapshot().deviceError).toBe("Publication aborted");
        expect(vm.getSnapshot().screenShareQuality).toEqual(previous);
        vm.dispose();
    });

    it("persists the engine-confirmed audio choice when the source picker changes it", async () => {
        const bridge = createBridge({
            sharingScreen: true,
            screenShareQuality: {
                resolutionHeight: 1080,
                frameRate: 30,
                maxBitrate: null,
                includeSystemAudio: false,
            },
        });
        const confirmed = { ...bridge.state.screenShareQuality, resolutionHeight: 720 };
        vi.mocked(bridge.actions.updateScreenShareQuality).mockResolvedValue(confirmed);
        const pipeline = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });

        await vm.updateScreenShareQuality({ includeSystemAudio: true });

        expect(vm.getSnapshot().screenShareQuality).toEqual(confirmed);
        expect(pipeline).toHaveBeenCalledWith(confirmed);
        vm.dispose();
    });

    it("forwards raising a hand and sending a reaction to the retained engine", () => {
        const bridge = createBridge();
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        vm.toggleRaisedHand();
        vm.sendReaction("👍");
        expect(bridge.actions.toggleRaisedHand).toHaveBeenCalledOnce();
        expect(bridge.actions.sendReaction).toHaveBeenCalledWith({ emoji: "👍", name: "👍" });
        vm.dispose();
    });
    it("serializes rapid partial quality changes after the previous engine confirmation", async () => {
        const bridge = createBridge();
        let confirm!: () => void;
        vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    confirm = resolve;
                }),
        );
        const pipeline = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        const resolution = vm.updateScreenShareQuality({ resolutionHeight: 720 });
        const frameRate = vm.updateScreenShareQuality({ frameRate: 15 });
        await Promise.resolve();
        expect(bridge.actions.updateScreenShareQuality).toHaveBeenCalledTimes(1);
        expect(vm.getSnapshot().screenShareQuality.resolutionHeight).toBe(1080);
        confirm();
        await Promise.all([resolution, frameRate]);
        expect(bridge.actions.updateScreenShareQuality).toHaveBeenLastCalledWith(
            expect.objectContaining({ resolutionHeight: 720, frameRate: 15 }),
        );
        expect(vm.getSnapshot().screenShareQuality).toMatchObject({ resolutionHeight: 720, frameRate: 15 });
        expect(pipeline).toHaveBeenCalledTimes(2);
        vm.dispose();
    });

    it("does not persist a late successful quality change after disposal", async () => {
        const bridge = createBridge();
        let confirm!: () => void;
        vi.mocked(bridge.actions.updateScreenShareQuality).mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    confirm = resolve;
                }),
        );
        const pipeline = vi.spyOn(DesktopVoicePipeline.instance, "setScreenShareQuality");
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        const pending = vm.updateScreenShareQuality({ frameRate: 15 });
        await Promise.resolve();
        vm.dispose();
        confirm();
        await pending;
        expect(vm.getSnapshot().screenShareQuality.frameRate).toBe(30);
        expect(pipeline).not.toHaveBeenCalled();
    });

    it("enumerates labelled and anonymous devices, refreshes selections and releases listeners", async () => {
        const device = (id: string, label = ""): MediaDeviceInfo => ({
            deviceId: id,
            groupId: "",
            label,
            kind: "audioinput",
            toJSON: () => ({}),
        });
        vi.spyOn(MediaDeviceHandler, "getDevices").mockResolvedValue({
            [MediaDeviceKindEnum.AudioInput]: [device("microphone")],
            [MediaDeviceKindEnum.AudioOutput]: [device("speaker", "Desk speaker")],
            [MediaDeviceKindEnum.VideoInput]: [device("camera")],
        });
        vi.spyOn(MediaDeviceHandler, "getAudioInput").mockReturnValue("");
        vi.spyOn(MediaDeviceHandler, "getAudioOutput").mockReturnValue("speaker");
        vi.spyOn(MediaDeviceHandler, "getVideoInput").mockReturnValue("camera");
        const output = vi.spyOn(MediaDeviceHandler.instance, "setAudioOutput").mockResolvedValue(undefined);
        const camera = vi.spyOn(MediaDeviceHandler.instance, "setVideoInput").mockResolvedValue(undefined);
        const unwatch = vi.spyOn(SettingsStore, "unwatchSetting");
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
        await vm.refreshDevices();
        expect(vm.getSnapshot().audioInputDevices).toEqual([
            { id: "microphone", label: "Microphone 1", selected: true },
        ]);
        expect(vm.getSnapshot().audioOutputDevices).toEqual([{ id: "speaker", label: "Desk speaker", selected: true }]);
        expect(vm.getSnapshot().videoInputDevices).toEqual([{ id: "camera", label: "Camera 1", selected: true }]);
        await vm.selectAudioOutput("speaker");
        await vm.selectVideoInput("camera");
        expect(output).toHaveBeenCalledWith("speaker");
        expect(camera).toHaveBeenCalledWith("camera");
        vm.dispose();
        expect(unwatch).toHaveBeenCalledTimes(5);
    });

    it("keeps the latest device enumeration when an older request resolves later", async () => {
        let resolveOld!: (devices: Awaited<ReturnType<typeof MediaDeviceHandler.getDevices>>) => void;
        const enumerate = vi
            .spyOn(MediaDeviceHandler, "getDevices")
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveOld = resolve;
                    }),
            )
            .mockResolvedValue({ audioinput: [], audiooutput: [], videoinput: [] });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
        await vm.refreshDevices();
        resolveOld({
            audioinput: [{ deviceId: "removed", label: "Stale" } as MediaDeviceInfo],
            audiooutput: [],
            videoinput: [],
        });
        await Promise.resolve();
        expect(vm.getSnapshot().audioInputDevices).toEqual([]);
        vm.dispose();
        await vm.refreshDevices();
        expect(enumerate).toHaveBeenCalledTimes(2);
    });

    it("preserves menu exclusivity and resets spotlight when its media disappears", () => {
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
        vm.setOpenTileMenuId("tile");
        vm.setActiveMenu("camera");
        expect(vm.getSnapshot()).toMatchObject({ activeMenu: "camera", openTileMenuId: null });
        vm.setOpenTileMenuId("tile");
        expect(vm.getSnapshot()).toMatchObject({ activeMenu: null, openTileMenuId: "tile" });
        vm.setSpotlightTileId("missing");
        expect(vm.getSnapshot().layoutMode).toBe("spotlight");
        vm.setBridge(createBridge());
        expect(vm.getSnapshot()).toMatchObject({ layoutMode: "grid", spotlightTileId: null });
        vm.setLayoutMode("spotlight");
        vm.setLayoutMode("grid");
        vm.dispose();
        vm.setBridge(createBridge({ roomName: "Ignored" }));
        expect(vm.getSnapshot().roomName).toBe("Lobby Voice");
    });

    it("leaves through the model, which echoes it at once, and restores participants on failure", async () => {
        const bridge = createBridge();
        vi.mocked(mockCall.disconnect).mockImplementation(async () => {
            throw new Error("Engine unavailable");
        });
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        await vm.leaveCall();
        expect(mockCall.setLocalLeavePending).toHaveBeenLastCalledWith(false);
        expect(vm.getSnapshot().deviceError).toBe("Engine unavailable");
        vm.dispose();
    });

    it("forwards retained lifecycle actions, reports async failures and ignores failures after disposal", async () => {
        const bridge = createBridge();
        vi.mocked(bridge.actions.sendReaction).mockRejectedValue("Reaction unavailable");
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        vm.joinCall();
        await vm.leaveCall();
        expect(mockCall.disconnect).toHaveBeenCalledOnce();
        expect(bridge.actions.leaveCall).not.toHaveBeenCalled();
        vm.returnToLobby();
        vm.requestDevicePermissions();
        vm.reconnect();
        vm.toggleLocalVideo();
        vm.dismissScreenShareError();
        for (const name of [
            "joinCall",
            "returnToLobby",
            "requestDevicePermissions",
            "reconnect",
            "toggleLocalVideo",
            "dismissScreenShareError",
        ] as const) {
            expect(bridge.actions[name]).toHaveBeenCalledOnce();
        }
        vm.sendReaction("🎉");
        await Promise.resolve();
        expect(vm.getSnapshot().deviceError).toBe("Reaction unavailable");
        vm.dismissDeviceError();
        vm.dispose();
        vm.sendReaction("🎉");
        await Promise.resolve();
        expect(vm.getSnapshot().deviceError).toBeNull();
    });

    it("starts and stops a share with deployment caps and exposes capture failures", async () => {
        const bridge = createBridge({
            screenSharePolicyLimits: { maxResolutionHeight: 540, maxFrameRate: 12, maxBitrate: 750_000 },
        });
        vi.mocked(bridge.actions.startScreenShare).mockRejectedValue(new Error("Capture cancelled"));
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
        vm.startScreenShareWithQuality({ resolutionHeight: 1440, frameRate: 60, maxBitrate: 6_000_000 });
        expect(bridge.actions.startScreenShare).toHaveBeenCalledWith(
            expect.objectContaining({ resolutionHeight: 540, frameRate: 12, maxBitrate: 750_000 }),
        );
        await Promise.resolve();
        expect(vm.getSnapshot().deviceError).toBe("Capture cancelled");
        vm.toggleScreenShare();
        expect(bridge.actions.startScreenShare).toHaveBeenCalledTimes(2);
        vm.setBridge(createBridge({ sharingScreen: true }));
        vm.toggleScreenShare();
        expect(vm.getSnapshot().sharingScreen).toBe(true);
        vm.dispose();
    });

    it("uses the existing room navigation, fullscreen and docking services", async () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch");
        const invite = vi.spyOn(RoomInvite, "showRoomInviteDialog").mockImplementation(() => undefined);
        const docked = vi.spyOn(ActiveWidgetStore.instance, "isDocked").mockReturnValue(true);
        vi.spyOn(ActiveWidgetStore.instance, "getWidgetPersistence").mockReturnValue(true);
        const audio = vi.fn(() => null);
        const vm = new DesktopCallStageViewModel({
            client: mockClient,
            call: mockCall,
            bridge: createBridge({ renderAudioElement: audio }),
        });
        vm.openInviteDialog();
        vm.showRoomChat();
        expect(invite).toHaveBeenCalledWith("!voice:example.org");
        expect(dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, room_id: "!voice:example.org", view_call: false }),
        );
        expect(vm.renderAudioElement()).toBeNull();
        expect(audio).toHaveBeenCalledOnce();
        docked.mockReturnValue(false);
        ActiveWidgetStore.instance.emit(ActiveWidgetStoreEvent.Undock);
        expect(vm.getSnapshot().miniMode).toBe(true);
        const stage = document.createElement("div");
        stage.requestFullscreen = vi.fn().mockResolvedValue(undefined);
        vm.toggleFullscreen(stage);
        expect(stage.requestFullscreen).toHaveBeenCalledOnce();
        const exit = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
        Object.defineProperty(document, "fullscreenElement", { configurable: true, value: stage });
        document.dispatchEvent(new Event("fullscreenchange"));
        expect(vm.getSnapshot().isFullscreen).toBe(true);
        vm.toggleFullscreen(stage);
        expect(exit).toHaveBeenCalledOnce();
        vm.dispose();
        Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
    });

    it("tucks the strip of other tiles away on request and while fullscreen, and restores it after", () => {
        const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
        expect(vm.getSnapshot().participantsOpen).toBe(true);
        vm.setParticipantsOpen(false);
        expect(vm.getSnapshot().participantsOpen).toBe(false);
        vm.setParticipantsOpen(true);
        const stage = document.createElement("div");
        Object.defineProperty(document, "fullscreenElement", { configurable: true, value: stage });
        document.dispatchEvent(new Event("fullscreenchange"));
        expect(vm.getSnapshot()).toMatchObject({ isFullscreen: true, participantsOpen: false });
        // Showing the strip in fullscreen is the user's choice to make.
        vm.setParticipantsOpen(true);
        expect(vm.getSnapshot().participantsOpen).toBe(true);
        Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
        document.dispatchEvent(new Event("fullscreenchange"));
        expect(vm.getSnapshot()).toMatchObject({ isFullscreen: false, participantsOpen: true });
        vm.dispose();
    });

    describe("watch together", () => {
        beforeEach(() => watchTogether.setActive(false));

        it("focuses the shared player when something starts, and keeps it focused as the call changes", () => {
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
            expect(vm.getSnapshot()).toMatchObject({ layoutMode: "grid", watchTogetherActive: false });
            watchTogether.setActive(true);
            expect(vm.getSnapshot()).toMatchObject({
                layoutMode: "spotlight",
                spotlightTileId: WATCH_TOGETHER_TILE_ID,
                watchTogetherActive: true,
            });
            vm.setBridge(createBridge({ participantCount: 3 }));
            expect(vm.getSnapshot().spotlightTileId).toBe(WATCH_TOGETHER_TILE_ID);
            vm.dispose();
        });

        it("hands the spotlight back when the activity ends", () => {
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
            watchTogether.setActive(true);
            watchTogether.setActive(false);
            expect(vm.getSnapshot()).toMatchObject({
                layoutMode: "grid",
                spotlightTileId: null,
                watchTogetherActive: false,
            });
            vm.dispose();
        });

        it("opens on the shared player when joining a call where something is already playing", () => {
            watchTogether.setActive(true);
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
            expect(vm.getSnapshot()).toMatchObject({
                layoutMode: "spotlight",
                spotlightTileId: WATCH_TOGETHER_TILE_ID,
            });
            vm.dispose();
        });
    });

    describe("watching streams", () => {
        const engineSound = (): AetherMediaVolumeController => {
            const ctrl = {
                volume: 1,
                muted: false,
                setVolume: vi.fn(),
                toggleMuted: vi.fn(),
            };
            return ctrl;
        };
        const remoteShare = (
            userId: string,
            streamAudioVolume: AetherMediaVolumeController | null = null,
        ): AetherScreenShareMediaItem => ({
            id: `s-${userId}`,
            userId,
            identity: `${userId}:DEVICE`,
            displayName: userId,
            local: false,
            videoEnabled: true,
            audioEnabled: true,
            unencryptedWarning: false,
            encryptionStatus: "okay",
            video: null,
            streamAudioVolume,
        });
        const BOB = "@bob:example.org";
        const CAROL = "@carol:example.org";

        it("offers a stream someone starts instead of showing it, and keeps its sound muted", () => {
            const sound = engineSound();
            const vm = new DesktopCallStageViewModel({
                client: mockClient,
                call: mockCall,
                bridge: createBridge({ screenShares: [remoteShare(BOB, sound)] }),
            });
            expect(vm.getSnapshot().spotlightTileId).not.toBe(`s-${BOB}`);
            expect(vm.getSnapshot().screenShares[0]).toMatchObject({ watching: false, streamAudioMuted: true });
            expect(sound.toggleMuted).toHaveBeenCalledOnce();
            vm.dispose();
        });

        it("watches a stream on request, brings it into view and plays its sound", () => {
            const sound = engineSound();
            const vm = new DesktopCallStageViewModel({
                client: mockClient,
                call: mockCall,
                bridge: createBridge({ screenShares: [remoteShare(BOB, sound)] }),
            });
            vm.watchStream(`s-${BOB}`);
            expect(vm.getSnapshot()).toMatchObject({ layoutMode: "spotlight", spotlightTileId: `s-${BOB}` });
            expect(vm.getSnapshot().screenShares[0]).toMatchObject({ watching: true, streamAudioMuted: false });
            expect(sound.toggleMuted).toHaveBeenCalledTimes(2);
            expect(mockCall.streamWatching.watchedStream?.userId).toBe(BOB);
            vm.dispose();
        });

        it("stops watching while staying in the call, handing the stage to the next stream or the grid", () => {
            const vm = new DesktopCallStageViewModel({
                client: mockClient,
                call: mockCall,
                bridge: createBridge({ screenShares: [remoteShare(BOB), remoteShare(CAROL)] }),
            });
            vm.watchStream(`s-${CAROL}`);
            vm.watchStream(`s-${BOB}`);
            expect(vm.getSnapshot().spotlightTileId).toBe(`s-${BOB}`);

            vm.stopWatchingStream(`s-${BOB}`);
            expect(vm.getSnapshot()).toMatchObject({ layoutMode: "spotlight", spotlightTileId: `s-${CAROL}` });
            expect(vm.getSnapshot().screenShares.map((s) => s.watching)).toEqual([false, true]);

            vm.stopWatchingStream(`s-${CAROL}`);
            expect(vm.getSnapshot()).toMatchObject({ layoutMode: "grid", spotlightTileId: null });
            expect(mockCall.disconnect).not.toHaveBeenCalled();
            vm.dispose();
        });

        it("silences a stream turned up from mute once the user stops watching it", () => {
            const engine = new EngineSound();
            const vm = new DesktopCallStageViewModel({
                client: mockClient,
                call: mockCall,
                bridge: createBridge({ screenShares: [remoteShare(BOB, engine.controller())] }),
            });
            vm.watchStream(`s-${BOB}`);
            vm.toggleScreenShareAudioMuted(`s-${BOB}`);
            vm.setScreenShareAudioVolume(`s-${BOB}`, 80);
            expect(engine.volume).toBe(0.8);

            vm.stopWatchingStream(`s-${BOB}`);
            expect(engine.muted).toBe(true);
            vm.dispose();
        });

        it("leaves fullscreen when the stream shown in it is no longer watched", async () => {
            const exit = vi.fn().mockResolvedValue(undefined);
            Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
            const vm = new DesktopCallStageViewModel({
                client: mockClient,
                call: mockCall,
                bridge: createBridge({ screenShares: [remoteShare(BOB)] }),
            });
            vm.watchStream(`s-${BOB}`);
            Object.defineProperty(document, "fullscreenElement", { configurable: true, value: document.body });
            document.dispatchEvent(new Event("fullscreenchange"));
            expect(vm.getSnapshot().isFullscreen).toBe(true);

            vm.stopWatchingStream(`s-${BOB}`);
            expect(exit).toHaveBeenCalledOnce();
            Object.defineProperty(document, "fullscreenElement", { configurable: true, value: null });
            document.dispatchEvent(new Event("fullscreenchange"));
            vm.dispose();
        });

        it("shows a stream watched from elsewhere once the call has it, and focuses it on request", () => {
            mockCall.streamWatching.requestWatch(BOB);
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge: createBridge() });
            vm.setBridge(createBridge({ screenShares: [remoteShare(CAROL), remoteShare(BOB)] }));
            expect(vm.getSnapshot()).toMatchObject({ layoutMode: "spotlight", spotlightTileId: `s-${BOB}` });

            vm.watchStream(`s-${CAROL}`);
            expect(vm.getSnapshot().spotlightTileId).toBe(`s-${CAROL}`);
            // Going back to the call from the floating stream window brings its stream into view.
            mockCall.streamWatching.focus(`${BOB}:DEVICE`);
            expect(vm.getSnapshot().spotlightTileId).toBe(`s-${BOB}`);
            vm.dispose();
        });

        it("hands the call's streams to the floating window only while the stage shows them", () => {
            const vm = new DesktopCallStageViewModel({
                client: mockClient,
                call: mockCall,
                bridge: createBridge({ screenShares: [remoteShare(BOB)] }),
            });
            expect(mockCall.streamWatching.presented).toBe(true);
            expect(mockCall.streamWatching.streams.map((s) => s.userId)).toEqual([BOB]);
            vm.dispose();
            expect(mockCall.streamWatching.presented).toBe(false);
        });

        it("joins from the lobby to watch someone's stream", () => {
            const bridge = createBridge();
            const vm = new DesktopCallStageViewModel({ client: mockClient, call: mockCall, bridge });
            vm.watchStreamOf(BOB);
            expect(bridge.actions.joinCall).toHaveBeenCalledOnce();
            vm.setBridge(createBridge({ screenShares: [remoteShare(BOB)] }));
            expect(vm.getSnapshot().screenShares[0].watching).toBe(true);
            vm.dispose();
        });
    });
});
