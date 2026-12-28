import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { FALLBACK_ICE_SERVER } from "matrix-js-sdk/src/webrtc/call";
import {
    BaseViewModel,
    type RemotePlayClipboardNotice,
    type RemotePlayControlBlock,
    type RemotePlayGuestState,
    type RemotePlayHostState,
    type RemotePlayShareComputerState,
    type RemotePlayPerson,
    type RemotePlayDriverState,
    type RemotePlayUnavailableReason,
    type RemotePlayViewActions,
    type RemotePlayViewSnapshot,
    type RemotePlayVoiceOverlay,
    type RemotePlayStreamSettings,
    REMOTE_PLAY_BITRATES,
    REMOTE_PLAY_FRAME_RATES,
    REMOTE_PLAY_HEIGHTS,
} from "@element-hq/web-shared-components";
import type {
    RemotePlayDriverInstallResult,
    RemotePlayPadApi,
    RemotePlayPadEvent,
    RemotePlayPadType,
    RemotePlayPermission,
} from "shared-types";

import { CallEvent, type ElementCall } from "../../models/Call";
import { mediaFromMxc } from "../../customisations/Media";
import { getInitialLetter } from "../../Avatar";
import PlatformPeg from "../../PlatformPeg";
import { _t } from "../../languageHandler";
import { DesktopPadSink } from "../../activities/remote-play/DesktopPadSink";
import { RemotePlayControl, type ControlSession } from "../../activities/remote-play/RemotePlayControl";
import {
    GuestEvent,
    RemotePlayGuest,
    type GuestPhase,
    type HostOffer,
} from "../../activities/remote-play/RemotePlayGuest";
import {
    HostEvent,
    RemotePlayHost,
    mayControl,
    type DeviceTrust,
    type PendingRequest,
} from "../../activities/remote-play/RemotePlayHost";
import { buttonOfMouseButton, usageOfCode } from "../../activities/remote-play/RemotePlayDesk";
import { padStateFromGamepad, type GamepadLike } from "../../activities/remote-play/RemotePlayPad";
import { type Device, sameDevice } from "../../activities/remote-play/RemotePlaySeats";
import { Routes } from "../../activities/remote-play/RemotePlayTransport";
import {
    DEFAULT_STREAM_SETTINGS,
    sendableCodecs,
    type StreamOptions,
    type StreamSettings,
} from "../../activities/remote-play/RemotePlayStream";
import { NO_STATS } from "../../activities/remote-play/RemotePlayStreamStats";
import { RemotePlaySound, type SoundLevel } from "../../activities/remote-play/RemotePlaySound";
import SettingsStore from "../../settings/SettingsStore";
import { getServerVoiceMute, onServerVoiceMutesChanged } from "../../utils/call/serverVoiceMute";
import { StreamWatchingEvent } from "../../utils/call/StreamWatching";
import { letsOthersPlay, setLetsOthersPlay } from "../../activities/remote-play/LetOthersPlay";

interface Props {
    client: MatrixClient;
    call: ElementCall;
}

/** A finished game's message goes away by itself after this long. */
const ENDED_MESSAGE_MS = 8_000;

/** How many people are in a call, each counted once however many devices they joined from. */
const peopleIn = (call: { participants?: Map<unknown, unknown> }): number => call.participants?.size ?? 0;

/**
 * How long after this device's share stops while others can play a new share still counts as the same one: a change
 * to the share, such as turning its sound on, stops and starts it again, and the players stay welcome.
 */
const SHARE_RESTART_MS = 10_000;

/** Where this device remembers who shows over a game played fullscreen. */
const VOICE_OVERLAY_KEY = "aether_remote_play_voice_overlay";
const PAD_TYPE_KEY = "aether_remote_play_pad_type";
const VOICE_OVERLAYS: readonly RemotePlayVoiceOverlay[] = ["off", "always", "speaking"];

/** The controller type the person chose on this device, or null to go by the controller in hand. */
function storedPadType(): RemotePlayPadType | null {
    try {
        const stored = localStorage.getItem(PAD_TYPE_KEY);
        if (stored === "dualshock4" || stored === "xbox360") return stored;
    } catch {
        // Storage can be unavailable in some contexts.
    }
    return null;
}

/** PlayStation controllers, by Sony's USB vendor id or their name, play as one; every other as an Xbox controller. */
const PLAYSTATION_PAD = /054c|sony|playstation|dualshock|dualsense/i;

function storedVoiceOverlay(): RemotePlayVoiceOverlay {
    try {
        const stored = localStorage.getItem(VOICE_OVERLAY_KEY);
        return VOICE_OVERLAYS.find((overlay) => overlay === stored) ?? "speaking";
    } catch {
        return "speaking";
    }
}

/** Where this device remembers whether games show their connection's figures. */
const STATS_OVERLAY_KEY = "aether_remote_play_stats_overlay";

function storedStatsOverlay(): boolean {
    try {
        return localStorage.getItem(STATS_OVERLAY_KEY) === "on";
    } catch {
        return false;
    }
}

/** Where this device remembers how it sends its games. */
const STREAM_SETTINGS_KEY = "aether_remote_play_stream";

/** Keeps only settings this device can use, falling back to the defaults for the rest. */
function validStreamSettings(raw: Partial<Record<keyof StreamSettings, unknown>>): StreamSettings {
    const pick = <T>(value: unknown, allowed: readonly T[], fallback: T): T =>
        allowed.includes(value as T) ? (value as T) : fallback;
    const defaults = DEFAULT_STREAM_SETTINGS;
    return {
        frameRate: pick(raw.frameRate, REMOTE_PLAY_FRAME_RATES, defaults.frameRate),
        maxHeight: pick(raw.maxHeight, REMOTE_PLAY_HEIGHTS, defaults.maxHeight),
        maxKbps: pick(raw.maxKbps, REMOTE_PLAY_BITRATES, defaults.maxKbps),
        codec: pick(raw.codec, sendableCodecs(), defaults.codec),
    };
}

function storedStreamSettings(): StreamSettings {
    try {
        const stored = JSON.parse(localStorage.getItem(STREAM_SETTINGS_KEY) ?? "{}");
        return validStreamSettings(typeof stored === "object" && stored ? stored : {});
    } catch {
        return DEFAULT_STREAM_SETTINGS;
    }
}

/**
 * Wheel turning in 120ths of a notch, by `WheelEvent.deltaMode`: browsers report a notch as about 100 pixels or
 * three lines, and a page as a few notches.
 */
const WHEEL_SCALE = [1.2, 40, 360];

/** A window's controllers; empty where the Gamepad API is missing. */
function readGamepads(source: Navigator | undefined): readonly (GamepadLike | null)[] {
    return source?.getGamepads ? source.getGamepads() : [];
}

/**
 * Moving focus between the call's windows blurs one before the other gains it, in no set order and not always
 * within one task. While the stage is popped out and no call window has focus, the guest holds its last state for
 * this long, taking nothing new, and lets go unless a call window has focus by then.
 */
const FOCUS_HANDOFF_MS = 50;

/** Events on a window showing the call that change whether controllers can be used. */
const WINDOW_EVENTS = ["focus", "blur", "gamepadconnected", "gamepaddisconnected"] as const;

/**
 * Remote play for one call: lets the person sharing a game take others as players, each with their own controller,
 * and lets everyone else join a sharer's game. Nobody plays without the sharer allowing it, and the sharer can take
 * any seat back, pause everyone, or stop, at any time.
 */
export class RemotePlayViewModel extends BaseViewModel<RemotePlayViewSnapshot, Props> implements RemotePlayViewActions {
    private static readonly shared = new WeakMap<ElementCall, { vm: RemotePlayViewModel; owners: number }>();

    /** One per call, shared by every view of it, so moving between views never ends a game. */
    public static acquire(props: Props): { vm: RemotePlayViewModel; release: () => void } {
        let entry = this.shared.get(props.call);
        if (!entry) {
            entry = { vm: new RemotePlayViewModel(props), owners: 0 };
            this.shared.set(props.call, entry);
        }
        entry.owners++;
        let released = false;
        return {
            vm: entry.vm,
            release: () => {
                if (released) return;
                released = true;
                if (--entry.owners === 0) {
                    entry.vm.dispose();
                    this.shared.delete(props.call);
                }
            },
        };
    }

    /** The call's remote play while a view of the call has it, without keeping it for one more. */
    public static of(call: ElementCall): RemotePlayViewModel | null {
        return this.shared.get(call)?.vm ?? null;
    }

    private readonly control: RemotePlayControl;
    private readonly routes: Routes;
    private readonly guest: RemotePlayGuest;
    private host: RemotePlayHost | null = null;
    /** Why the last attempt to host failed, until the next attempt. */
    private unavailable: RemotePlayUnavailableReason | null = null;
    private starting = false;
    /** Until when a share that starts again goes on letting others play, after one stopped while they could. */
    private resumeHostingUntil = 0;
    /** Whether this device's screen share was on at the last look, to tell a share that just started. */
    private wasSharing = false;
    /** A choice just made, until the setting reports it. */
    private letOthersPlayChoice: boolean | null = null;
    /**
     * Whether this device is verified by its owner, which a sharer needs before giving it their keyboard and mouse;
     * null until known.
     */
    private ownDeviceVerified: boolean | null = null;
    /** The controller type the person chose, if they did. */
    private chosenPadType = storedPadType();
    /** Whether the person turned letting others play off while it was starting. */
    private startCancelled = false;
    /** Installing the missing controller driver, while it is missing. */
    private driver: RemotePlayDriverState = "ready";
    /** Whether the driver installer finished, so a driver still missing needs a restart rather than another install. */
    private driverInstalled = false;
    private stopPadEvents?: () => void;
    /** Windows other than this one showing the call, such as a popped-out stage. */
    private readonly stageWindows = new Set<Window>();
    private focusTimer?: ReturnType<typeof setTimeout>;
    private endedTimer?: ReturnType<typeof setTimeout>;
    private lastGuestPhase?: GuestPhase;
    private readonly notifications = new Map<string, Notification>();
    /** The request whose control the host is being asked about in the desktop app's own dialog. */
    private confirmingRequest: string | null = null;
    /** Who last had control of this computer, while hosting: when they no longer do, the desktop app lets go. */
    private controlGrant: string | null = null;
    private controlGeneration = 0;
    private clipboardNotice: RemotePlayClipboardNotice | null = null;
    private clipboardTimer?: ReturnType<typeof setTimeout>;
    private stopClipboardEvents?: () => void;
    /** Someone the host just took control back from, for a moment. */
    private tookBackFrom: string | null = null;
    private tookBackTimer?: ReturnType<typeof setTimeout>;
    /** Pointer and wheel movement smaller than a unit, carried to the next event. */
    private motionRest = { x: 0, y: 0, wheel: 0, hwheel: 0 };

    public constructor(props: Props) {
        super(props, {
            shareComputer: window.electron?.remotePlay ? "off" : "unavailable",
            letOthersPlay: window.electron?.remotePlay ? letsOthersPlay(peopleIn(props.call)) : undefined,
            host: null,
            requests: [],
            guests: {},
            voiceOverlay: storedVoiceOverlay(),
            statsOverlay: storedStatsOverlay(),
            padType: storedPadType() ?? "xbox360",
        });
        const call = props.call;
        // The call's session object can be replaced on reconnection; always ask the call for the current one.
        const session: ControlSession = {
            get memberships() {
                return call.session.memberships;
            },
            aetherSendSealed: (devices, type, content) => call.session.aetherSendSealed(devices, type, content),
        };
        this.control = new RemotePlayControl(props.client, call.roomId, session);
        this.routes = new Routes(
            () => call.session.memberships,
            () => call.remotePlayTransport?.remoteIdentities() ?? [],
        );
        const desktopClipboard = this.pads?.clipboard;
        this.guest = new RemotePlayGuest({
            control: this.control,
            routes: this.routes,
            gamepads: this.gamepads,
            self: { userId: props.client.getUserId() ?? "", deviceId: props.client.getDeviceId() ?? "" },
            streamOptions: this.streamOptions,
            clipboard:
                desktopClipboard || navigator.clipboard
                    ? {
                          access: (id, enabled) => desktopClipboard?.setAccess(id, enabled ? "guest" : null),
                          read: async (id) => {
                              if (desktopClipboard) return desktopClipboard.read(id);
                              const clipboard = (this.focusedStageWindow() ?? window).navigator.clipboard;
                              return { text: await clipboard.readText() };
                          },
                          write: async (id, text) => {
                              if (desktopClipboard) return desktopClipboard.write(id, text);
                              await (this.focusedStageWindow() ?? window).navigator.clipboard.writeText(text);
                              return true;
                          },
                          notice: (kind) => this.onClipboardNotice("guest", kind),
                      }
                    : undefined,
        });
        this.disposables.track(() => this.guest.dispose());
        this.disposables.track(() => this.sound.dispose());
        this.disposables.track(onServerVoiceMutesChanged(props.client, () => this.sound.refresh()));
        this.disposables.trackListener(this.guest, GuestEvent.Changed, this.onGuestChanged);

        this.disposables.trackListener(call.streamWatching, StreamWatchingEvent.Stopped, this.onStoppedWatching);
        this.disposables.track(() => call.streamWatching.setPlayed([]));
        this.disposables.trackListener(call, CallEvent.RemotePlayTransport, this.bindTransport);
        this.disposables.trackListener(call, CallEvent.ScreenShare, this.onScreenShare);
        // Whether shares let others play follows the size of the call until the person chooses.
        this.disposables.trackListener(call, CallEvent.Participants, this.refresh);
        const choiceRef = SettingsStore.watchSetting("desktopLetOthersPlay", null, () => {
            this.letOthersPlayChoice = null;
            this.refresh();
        });
        this.disposables.track(() => SettingsStore.unwatchSetting(choiceRef));
        this.disposables.track(this.watchWindow(window));
        this.disposables.track(() => {
            clearTimeout(this.endedTimer);
            clearTimeout(this.focusTimer);
            clearTimeout(this.tookBackTimer);
            clearTimeout(this.clipboardTimer);
        });
        this.disposables.track(this.stopHosting);
        this.disposables.track(() => this.props.call.setSharingComputer(false));
        // Last: the guest and host above still tell the other side they are going.
        this.disposables.track(() => this.control.dispose());
        this.guest.setFocused(typeof document === "undefined" || this.hasFocus());
        void this.checkOwnDevice();
        this.bindTransport();
        // A share already on when the call's views open was started before: it keeps its mode.
        this.wasSharing = call.screenShare.sharing;
        this.onScreenShare();
    }

    /** The desktop app's virtual controllers; absent outside the desktop app. */
    private get pads(): RemotePlayPadApi | undefined {
        return window.electron?.remotePlay;
    }

    private readonly bindTransport = (): void => {
        const transport = this.props.call.remotePlayTransport;
        this.guest.setTransport(transport);
        this.host?.setTransport(transport);
    };

    private watchWindow(target: Window): () => void {
        const onEvent = (event: Event): void => {
            if (event.type === "focus" || event.type === "blur") this.onFocus();
            else this.onControllersChanged();
        };
        let copyTimer: ReturnType<typeof setTimeout> | undefined;
        const readClipboard = (): void => {
            if (!target.document.hidden) void this.guest.readClipboard();
        };
        const onCopy = (): void => {
            clearTimeout(copyTimer);
            // The copy event runs before the operating system clipboard is updated.
            copyTimer = setTimeout(readClipboard, 0);
        };
        for (const name of WINDOW_EVENTS) target.addEventListener(name, onEvent);
        target.addEventListener("focus", readClipboard);
        target.document.addEventListener("visibilitychange", readClipboard);
        target.document.addEventListener("copy", onCopy, true);
        return () => {
            for (const name of WINDOW_EVENTS) target.removeEventListener(name, onEvent);
            target.removeEventListener("focus", readClipboard);
            target.document.removeEventListener("visibilitychange", readClipboard);
            target.document.removeEventListener("copy", onCopy, true);
            clearTimeout(copyTimer);
        };
    }

    /**
     * Shows the call's stage in another window too, such as a popped-out stage: controllers keep playing while that
     * window has focus. Returns the function to call when it stops.
     */
    public watchStageWindow = (stageWindow: Window): (() => void) => {
        if (stageWindow === window || this.stageWindows.has(stageWindow)) return () => {};
        this.stageWindows.add(stageWindow);
        const unwatch = this.watchWindow(stageWindow);
        this.onFocus();
        return () => {
            unwatch();
            this.stageWindows.delete(stageWindow);
            this.onFocus();
        };
    };

    /**
     * The controllers. A window only sees a controller once it has been used there, so a popped-out stage that just
     * gained focus may not see one the call's own window does: each slot comes from this window if it can read it.
     */
    private readonly gamepads = (): readonly (GamepadLike | null)[] => {
        const own = readGamepads(globalThis.navigator);
        const stageWindow = this.focusedStageWindow();
        if (!stageWindow) return own;
        const other = readGamepads(stageWindow.navigator);
        const usable = (pad: GamepadLike | null | undefined): pad is GamepadLike =>
            !!pad && padStateFromGamepad(pad) !== null;
        return Array.from({ length: Math.max(own.length, other.length) }, (_, index) =>
            usable(own[index]) ? own[index] : (other[index] ?? own[index] ?? null),
        );
    };

    private focusedStageWindow(): Window | undefined {
        return [...this.stageWindows].find((stageWindow) => stageWindow.document.hasFocus());
    }

    /** Whether any window showing the call has focus. */
    private hasFocus(): boolean {
        return document.hasFocus() || this.focusedStageWindow() !== undefined;
    }

    /**
     * Looks again whether this device is signed by its account, as the person may have just verified it elsewhere.
     * A host lets only such a device control: a device always trusts itself, so that alone says nothing here.
     */
    private async checkOwnDevice(): Promise<void> {
        const { client } = this.props;
        const userId = client.getUserId();
        const deviceId = client.getDeviceId();
        if (!userId || !deviceId) return;
        try {
            const status = await client.getCrypto()?.getDeviceVerificationStatus(userId, deviceId);
            const verified = !!status && (status.signedByOwner || status.crossSigningVerified);
            if (this.isDisposed || verified === this.ownDeviceVerified) return;
            this.ownDeviceVerified = verified;
            this.refresh();
        } catch (error) {
            logger.warn("Remote play: could not check whether this device is verified", error);
        }
    }

    private readonly onFocus = (): void => {
        if (this.hasFocus()) void this.checkOwnDevice();
        // With the call in one window there is nothing to hand over to: let go at once.
        if (this.hasFocus() || this.stageWindows.size === 0) {
            clearTimeout(this.focusTimer);
            this.focusTimer = undefined;
            this.guest.setFocused(this.hasFocus());
            return;
        }
        // The handover is timed from the first blur: more blurs meanwhile do not put off letting go.
        if (this.focusTimer !== undefined) return;
        this.guest.focusMoving();
        this.focusTimer = setTimeout(() => {
            this.focusTimer = undefined;
            if (!this.isDisposed) this.guest.setFocused(this.hasFocus());
        }, FOCUS_HANDOFF_MS);
    };

    private readonly onScreenShare = (): void => {
        const sharing = this.props.call.screenShare.sharing;
        const started = sharing && !this.wasSharing;
        this.wasSharing = sharing;
        // A game share ends with the screen share: every player's controller goes with it.
        if (!sharing && this.host) {
            this.stopHosting();
            this.resumeHostingUntil = Date.now() + SHARE_RESTART_MS;
        } else if (
            sharing &&
            (Date.now() < this.resumeHostingUntil || (started && !!this.pads && this.effectiveLetOthersPlay()))
        ) {
            this.resumeHostingUntil = 0;
            void this.startHosting();
        } else this.refresh();
    };

    private shareComputerState(host: RemotePlayHostState | null): RemotePlayShareComputerState {
        if (!this.pads) return "unavailable";
        if (host?.kind === "on") return "on";
        if (host?.kind === "off" && host.starting) return "starting";
        return "off";
    }

    private readonly onGuestChanged = (): void => {
        const phase = this.guest.phase;
        // The guest changes with every announcement too: only a game that just ended starts the countdown.
        if (phase.kind === "ended" && this.lastGuestPhase !== phase) {
            clearTimeout(this.endedTimer);
            this.endedTimer = setTimeout(() => this.guest.dismiss(), ENDED_MESSAGE_MS);
        } else if (phase.kind !== "ended") {
            clearTimeout(this.endedTimer);
        }
        this.lastGuestPhase = phase;
        this.updatePlayedShares();
        this.showPicture();
        this.playSound();
        this.refresh();
    };

    /** Every key of the screen share whose game the user plays or asked to play, and the device sharing it. */
    private played: { host: Device; shares: readonly string[] } | null = null;

    private updatePlayedShares(): void {
        const phase = this.guest.phase;
        if (phase.kind === "requesting" || phase.kind === "playing") {
            const { host } = phase;
            const shares = this.routes.allIdentitiesOf(host);
            // The call can lose sight of the device for a while: what it was known by still counts.
            if (shares.length > 0) this.played = { host, shares };
            else if (!this.played || !sameDevice(this.played.host, host)) {
                this.played = { host, shares: [this.shareOf(host)] };
            }
        } else {
            this.played = null;
        }
        this.props.call.streamWatching.setPlayed(this.played?.shares ?? []);
    }

    /** Nobody plays a game they do not see: no longer watching its stream leaves it. */
    private readonly onStoppedWatching = (...args: unknown[]): void => {
        // trackListener types its listeners loosely; StreamWatchingEvent.Stopped passes the stream's key.
        const [key] = args as [string];
        if (!this.played?.shares.includes(key)) return;
        this.guest.cancel();
        this.guest.leave();
    };

    /**
     * Where direct game connections may route through when the two computers cannot reach each other: the
     * homeserver's relays, or the fallback server where the person allowed it in the call settings.
     */
    private readonly streamOptions = (): StreamOptions => {
        const client = this.props.client;
        const iceServers: RTCIceServer[] = client
            .getTurnServers()
            .map(({ urls, username, credential }) => ({ urls, username, credential }));
        if (iceServers.length === 0 && client.isFallbackICEServerAllowed()) {
            iceServers.push({ urls: [FALLBACK_ICE_SERVER] });
        }
        return { iceServers };
    };

    /** The video element showing the game straight from its host, while the view has one. */
    private pictureElement: HTMLVideoElement | null = null;

    public attachPicture = (video: HTMLVideoElement | null): void => {
        this.pictureElement = video;
        this.showPicture();
    };

    private showPicture(): void {
        const video = this.pictureElement;
        const picture = this.guest.directPicture;
        if (video && video.srcObject !== picture) video.srcObject = picture;
    }

    /**
     * The game straight from its host, while the user plays the game shared on a device and its picture comes that
     * way. The call stops sending its own copy of that share meanwhile, so anything else showing the share shows this.
     *
     * @param identity - The sharing device's media identity.
     */
    public directPictureOf(identity: string): MediaStream | null {
        const phase = this.guest.phase;
        if (phase.kind !== "playing" || this.routes.identityOf(phase.host) !== identity) return null;
        return this.guest.directPicture;
    }

    /** Plays the game's sound straight from its host, while it comes that way. */
    private readonly sound = new RemotePlaySound(
        () =>
            getServerVoiceMute(this.props.client, this.props.call.roomId, this.props.client.getUserId() ?? "").deafened,
    );
    /** How loud each sharer's sound is set to in the call, by their media identity. */
    private shareSound: ReadonlyMap<string, SoundLevel> = new Map();

    /** Takes how loud each sharer's sound is set to in the call, so a game straight from its host plays as loud. */
    public setShareSound(levels: ReadonlyMap<string, SoundLevel>): void {
        this.shareSound = levels;
        this.playSound();
    }

    private playSound(): void {
        const phase = this.guest.phase;
        const identity = phase.kind === "playing" ? this.routes.identityOf(phase.host) : undefined;
        const level = identity ? this.shareSound.get(identity) : undefined;
        if (level) this.sound.setLevel(level);
        this.sound.play(this.guest.directSound);
    }

    /**
     * Offers from devices whose screen share is shown here, freshest first. An offer belongs with a share: without
     * one, there is no game to see and nothing to leave it with. Matching the device, not just the person, keeps an
     * offer from one of their devices off the share of another.
     */
    private visibleOffers(): HostOffer[] {
        const sharers = new Set(this.props.call.screenShare.remoteSharerIdentities);
        const ownUserId = this.props.client.getUserId();
        return this.guest.offers.filter((offer) => offer.host.userId !== ownUserId && sharers.has(offer.identity));
    }

    private person(userId: string): RemotePlayPerson {
        const member = this.props.client.getRoom(this.props.call.roomId)?.getMember(userId);
        const displayName = member?.rawDisplayName || member?.name || userId;
        const mxc = member?.getMxcAvatarUrl();
        return {
            userId,
            displayName,
            avatarUrl: mxc ? (mediaFromMxc(mxc, this.props.client).getSquareThumbnailHttp(96) ?? undefined) : undefined,
            initialLetter: getInitialLetter(displayName) || "?",
        };
    }

    private hostState(): RemotePlayHostState | null {
        if (!this.props.call.screenShare.sharing) return null;
        const host = this.host;
        if (!host) {
            const unavailable = this.pads ? this.unavailable : "not_desktop";
            const driver = unavailable === "missing_driver" ? this.driver : null;
            return { kind: "off", unavailable, starting: this.starting, driver };
        }
        return {
            kind: "on",
            open: host.isOpen,
            paused: host.seats.isPaused,
            seats: host.seats.capacity,
            players: host.seats.list.map((seat) => ({
                ...this.person(seat.holder.userId),
                grantId: seat.grantId,
                seat: seat.seat,
                phase: seat.permissions.controller ? seat.phase : (seat.control ?? "waiting"),
                control: seat.control !== null,
                direct: host.directStats(seat.grantId),
                permissions: seat.permissions,
                canChangeControl:
                    (seat.granular || seat.control !== null) &&
                    host.canChangeDesktopInput(seat.grantId) &&
                    this.confirmingRequest === null,
                canShareClipboard: seat.granular && !!this.pads?.clipboard,
            })),
            tookBackFrom: this.tookBackFrom,
            stream: this.streamSettings,
            codecs: this.codecs,
        };
    }

    /** Why a request asking for control cannot have it now, or null when it can. */
    private controlBlock(host: RemotePlayHost, request: PendingRequest): RemotePlayControlBlock | null {
        if (!request.control) return null;
        if (!this.pads?.confirmControl) return "unavailable";
        if (!mayControl(request.trust)) return "unverified";
        if (host.seats.controlHolder || (this.confirmingRequest && this.confirmingRequest !== request.requestId)) {
            return "taken";
        }
        return host.canGrantControl(request.requestId) ? null : "unavailable";
    }

    /** The key of a host's screen share tile: its media identity. */
    private shareOf(host: Device): string {
        return this.routes.identityOf(host) ?? `${host.userId}:${host.deviceId}`;
    }

    private guestStates(): Record<string, RemotePlayGuestState> {
        const states: Record<string, RemotePlayGuestState> = {};
        const hasController = this.guest.hasController;
        const phase = this.guest.phase;
        const busy = phase.kind === "requesting" || phase.kind === "playing";
        for (const offer of this.visibleOffers()) {
            states[offer.identity] = {
                kind: "offer",
                open: offer.open,
                full: offer.players.length + 1 >= offer.seats,
                hasController,
                busy,
                control: offer.control,
                controlNeedsVerifiedDevice: offer.control && this.ownDeviceVerified === false,
            };
        }
        switch (phase.kind) {
            case "requesting":
                states[this.shareOf(phase.host)] = {
                    kind: "requesting",
                    hostName: this.person(phase.host.userId).displayName,
                    control: phase.control,
                };
                break;
            case "playing":
                states[this.shareOf(phase.host)] = {
                    kind: "playing",
                    hostName: this.person(phase.host.userId).displayName,
                    seat: phase.seat,
                    status: phase.status ?? "starting",
                    roundTripMs: phase.roundTripMs,
                    controllerConnected: phase.controllerConnected,
                    stalled: phase.stalled,
                    reconnecting: phase.reconnecting,
                    control: phase.control,
                    captured: phase.captured,
                    permissions: phase.permissions,
                    clipboardEnabled: phase.clipboardEnabled,
                    canShareClipboard: !!this.pads?.clipboard || !!navigator.clipboard,
                    ...(phase.cursor && { cursor: phase.cursor }),
                    direct: this.guest.directPicture ? (this.guest.directStats ?? NO_STATS) : null,
                };
                break;
            case "ended":
                states[this.shareOf(phase.host)] = {
                    kind: "ended",
                    hostName: this.person(phase.host.userId).displayName,
                    reason: phase.reason,
                };
                break;
        }
        return states;
    }

    /** A controller came or went: an unplugged one must let go of the game at once, not at the next poll. */
    private readonly onControllersChanged = (): void => {
        this.guest.checkControllers();
        this.refresh();
    };

    private readonly refresh = (): void => {
        const host = this.host;
        const hostState = this.hostState();
        const shareComputer = this.shareComputerState(hostState);
        this.props.call.setSharingComputer(shareComputer === "on" || shareComputer === "starting");
        this.snapshot.merge({
            shareComputer,
            letOthersPlay: this.pads ? this.effectiveLetOthersPlay() : undefined,
            host: hostState,
            requests: (host?.requests ?? []).map((request) => ({
                ...this.person(request.from.userId),
                id: request.requestId,
                trust: request.trust,
                control: request.control,
                controlBlocked: this.controlBlock(host!, request),
                confirming: this.confirmingRequest === request.requestId,
            })),
            guests: this.guestStates(),
            clipboardNotice: this.clipboardNotice,
            padType: this.padType(),
        });
    };

    private readonly trustOf = async (device: Device): Promise<DeviceTrust> => {
        const status = await this.props.client.getCrypto()?.getDeviceVerificationStatus(device.userId, device.deviceId);
        if (!status) return "unverified";
        if (status.crossSigningVerified || status.localVerified) return "verified";
        return status.signedByOwner ? "signed" : "unverified";
    };

    /** The sharer is probably in their game, not looking at the call: a request must reach them there. */
    private readonly onRequested = (request: PendingRequest): void => {
        this.refresh();
        if (typeof document === "undefined" || document.hasFocus()) return;
        const platform = PlatformPeg.get();
        const room = this.props.client.getRoom(this.props.call.roomId);
        if (!platform?.supportsNotifications() || !platform.maySendNotifications() || !room) return;
        const person = this.person(request.from.userId);
        try {
            const notification = platform.displayNotification(
                _t("voip|remote_play_request_title", { name: person.displayName }),
                _t("voip|remote_play_request_body"),
                person.avatarUrl ?? null,
                room,
            );
            this.notifications.set(request.requestId, notification);
        } catch (error) {
            logger.warn("Remote play: could not show a notification", error);
        }
    };

    private readonly onHostChanged = (): void => {
        // Answered and expired requests take their notifications with them.
        const waiting = new Set(this.host?.requests.map((request) => request.requestId));
        for (const [id, notification] of this.notifications) {
            if (waiting.has(id)) continue;
            notification.close();
            this.notifications.delete(id);
        }
        this.followControl();
        this.refresh();
    };

    /**
     * Whoever had control no longer does, however that came about: the desktop app lets go of the keyboard and mouse
     * and forgets the host's agreement, even when they were never made.
     */
    private followControl(): void {
        const grant = this.host?.seats.controlHolder?.grantId ?? null;
        if (grant === this.controlGrant) return;
        if (this.controlGrant !== null) this.pads?.closeDesk();
        this.controlGrant = grant;
    }

    private onPadEvent(host: RemotePlayHost, sink: DesktopPadSink, event: RemotePlayPadEvent): void {
        switch (event.type) {
            case "lost":
                host.controllersLost();
                break;
            // Only a failure of the seat's current controller ends it, not one of a controller closed since.
            case "failed":
                if (sink.isCurrent(event.seat, event.id)) host.controllerFailed(event.seat);
                break;
            case "rumble":
                if (sink.isCurrent(event.seat, event.id)) host.controllerRumble(event.seat, event);
                break;
            case "rested":
                if (sink.isCurrent(event.seat, event.id)) host.controllerRested(event.seat);
                break;
            case "desk-opened":
                break;
            case "desk-failed": {
                const holder = host.seats.controlHolder;
                if (!sink.isCurrentDesk(event.id) || !holder) break;
                logger.warn("Remote play: the keyboard and mouse could not be made");
                host.reclaimControl();
                break;
            }
            case "desk-cursor":
                if (sink.isCurrentDesk(event.id)) host.updateCursor(event.cursor);
                break;
            case "desk-rested":
                if (sink.isCurrentDesk(event.id)) host.deskRested();
                break;
            case "control-ended":
                // The host took control back outside the page, with the stop key, the tray or the lock screen.
                this.tookBack();
                break;
        }
    }

    /** Releases keyboard and mouse control and tells the host they have their computer back. */
    private tookBack(): void {
        this.controlGeneration++;
        const holder = this.host?.seats.controlHolder;
        if (!holder) return;
        clearTimeout(this.tookBackTimer);
        this.tookBackFrom = this.person(holder.holder.userId).displayName;
        this.tookBackTimer = setTimeout(() => {
            this.tookBackFrom = null;
            if (!this.isDisposed) this.refresh();
        }, ENDED_MESSAGE_MS);
        this.host?.reclaimControl();
    }

    public startHosting = async (): Promise<void> => {
        const pads = this.pads;
        this.startCancelled = false;
        if (this.host || this.starting || !pads || !this.props.call.screenShare.sharing) return;
        this.starting = true;
        this.refresh();
        try {
            const status = await pads.status();
            this.unavailable = status.available ? null : status.problem;
        } catch (error) {
            logger.warn("Remote play: could not check the virtual controllers", error);
            this.unavailable = "helper_failed";
        } finally {
            this.starting = false;
        }
        if (this.unavailable === "missing_driver" && this.driverInstalled) this.driver = "restart";
        // The share may have stopped, or the person decided against it, while the controllers were checked.
        if (
            this.startCancelled ||
            this.unavailable ||
            this.host ||
            this.isDisposed ||
            !this.props.call.screenShare.sharing
        ) {
            this.refresh();
            return;
        }
        this.beginHosting(pads);
    };

    public installDriver = async (): Promise<void> => {
        const pads = this.pads;
        if (!pads || this.unavailable !== "missing_driver" || this.driver === "installing") return;
        this.driver = "installing";
        this.refresh();
        let result: RemotePlayDriverInstallResult;
        try {
            result = await pads.installDriver();
        } catch (error) {
            logger.warn("Remote play: could not install the controller driver", error);
            result = "failed";
        }
        if (this.isDisposed) return;
        if (result === "installed") {
            // Carry on to what the host asked for in the first place.
            this.driverInstalled = true;
            this.driver = "ready";
            await this.startHosting();
            return;
        }
        this.driver = result === "restart" ? "restart" : result === "cancelled" ? "ready" : "failed";
        this.refresh();
    };

    private beginHosting(pads: RemotePlayPadApi): void {
        const sink = new DesktopPadSink(pads);
        const clipboard = pads.clipboard;
        const host: RemotePlayHost = new RemotePlayHost({
            control: this.control,
            routes: this.routes,
            sink,
            trustOf: this.trustOf,
            // Desktop apps from before keyboard and mouse control cannot give it.
            allowsControl: typeof pads.confirmControl === "function",
            clipboard: clipboard
                ? {
                      watch: (grantId, enabled) => clipboard.setAccess(grantId, enabled ? "host" : null),
                      write: (grantId, text) => clipboard.write(grantId, text),
                      notice: (kind) => this.onClipboardNotice("host", kind),
                  }
                : undefined,
            stream: {
                tracks: () => this.props.call.remotePlayTransport?.localShareTracks?.() ?? [],
                options: this.streamOptions,
                settings: () => this.streamSettings,
            },
        });
        host.on(HostEvent.Changed, this.onHostChanged);
        host.on(HostEvent.Requested, this.onRequested);
        this.host = host;
        this.stopPadEvents = pads.onEvent((event) => this.onPadEvent(host, sink, event));
        this.stopClipboardEvents = clipboard?.onChange((id, value) => host.shareClipboard(id, value));
        host.setTransport(this.props.call.remotePlayTransport);
        this.refresh();
    }

    public stopHosting = (): void => {
        const host = this.host;
        this.resumeHostingUntil = 0;
        this.host = null;
        this.controlGeneration++;
        this.stopClipboardEvents?.();
        this.stopClipboardEvents = undefined;
        this.stopPadEvents?.();
        this.stopPadEvents = undefined;
        if (host) {
            host.off(HostEvent.Changed, this.onHostChanged);
            host.off(HostEvent.Requested, this.onRequested);
            host.stop();
        }
        for (const notification of this.notifications.values()) notification.close();
        this.notifications.clear();
        if (this.controlGrant !== null || this.confirmingRequest !== null) this.pads?.closeDesk();
        this.controlGrant = null;
        this.confirmingRequest = null;
        this.refresh();
    };

    /** Whether shares from this device let others play now: a choice just made, else the setting. */
    private effectiveLetOthersPlay(): boolean {
        return this.letOthersPlayChoice ?? letsOthersPlay(peopleIn(this.props.call));
    }

    public setLetOthersPlay = (on: boolean): void => {
        if (!this.pads) return;
        this.letOthersPlayChoice = on;
        setLetsOthersPlay(on);
        if (!on) {
            // Also for a start still checking the controllers, and for a share that comes back shortly.
            this.startCancelled = true;
            this.resumeHostingUntil = 0;
        }
        if (!this.props.call.screenShare.sharing) {
            this.refresh();
            return;
        }
        if (on) void this.startHosting();
        else this.stopHosting();
    };

    public setOpen = (open: boolean): void => {
        this.host?.setOpen(open);
    };

    public setPaused = (paused: boolean): void => {
        this.host?.setPaused(paused);
        this.refresh();
    };

    public allow = async (requestId: string, control = false): Promise<void> => {
        const host = this.host;
        if (!host || this.confirmingRequest) return;
        if (!control) {
            await host.allow(requestId, false);
            return;
        }
        const request = host.requests.find((candidate) => candidate.requestId === requestId);
        if (!request || !host.canGrantControl(requestId)) return;
        await this.confirmNativeControl(requestId, this.person(request.from.userId), async (current) => {
            const seat = await host.allow(requestId, true, current);
            return !!seat?.control;
        });
    };

    private async confirmNativeControl(
        id: string,
        person: RemotePlayPerson,
        apply: (current: () => boolean) => boolean | Promise<boolean>,
    ): Promise<void> {
        const pads = this.pads;
        if (!pads?.confirmControl || this.confirmingRequest) return;
        const generation = this.controlGeneration;
        const current = (): boolean => !this.isDisposed && generation === this.controlGeneration;
        this.confirmingRequest = id;
        this.refresh();
        let agreed = false;
        let granted = false;
        try {
            agreed = await pads.confirmControl(person.displayName, person.userId);
            if (agreed && current()) granted = await apply(current);
        } catch (error) {
            logger.warn("Remote play: could not give control", error);
        } finally {
            if (agreed && (!granted || !current())) pads.closeDesk();
            if (this.confirmingRequest === id) this.confirmingRequest = null;
            if (!this.isDisposed) {
                this.followControl();
                this.refresh();
            }
        }
    }

    /** Changes the current permission on a live seat, asking the desktop before enabling native input. */
    public setPlayerPermission = async (
        grantId: string,
        permission: RemotePlayPermission,
        enabled: boolean,
    ): Promise<void> => {
        const host = this.host;
        if (!host) return;
        const native = permission === "keyboard" || permission === "mouse";
        if (!native || !enabled || host.seats.controlHolder?.grantId === grantId) {
            host.changePermissions(grantId, { [permission]: enabled });
            return;
        }
        const seat = host.seats.list.find((entry) => entry.grantId === grantId);
        if (!seat || !host.canChangeDesktopInput(grantId)) return;
        await this.confirmNativeControl(grantId, this.person(seat.holder.userId), () =>
            host.changePermissions(grantId, { [permission]: true }),
        );
    };

    /** Enables or disables sharing this guest device's clipboard. */
    public setClipboardEnabled = (enabled: boolean): void => this.guest.setClipboardEnabled(enabled);

    private onClipboardNotice(side: RemotePlayClipboardNotice["side"], kind: RemotePlayClipboardNotice["kind"]): void {
        if (this.isDisposed) return;
        clearTimeout(this.clipboardTimer);
        this.clipboardNotice = { side, kind };
        this.snapshot.merge({ clipboardNotice: this.clipboardNotice });
        this.clipboardTimer = setTimeout(() => {
            this.clipboardNotice = null;
            if (!this.isDisposed) this.snapshot.merge({ clipboardNotice: null });
        }, 4_000);
    }

    public decline = (requestId: string): void => {
        void this.host?.decline(requestId);
    };

    public removePlayer = (grantId: string): void => {
        this.host?.remove(grantId);
    };

    public takeBackControl = (): void => {
        this.tookBack();
    };

    public requestToPlay = (share: string): void => {
        // Checked again now: the share on screen must still be the device that offers.
        const offer = this.visibleOffers().find((candidate) => candidate.identity === share);
        if (!offer) return;
        // The first controller the app can read plays; a button press picks one instead.
        const pads = this.gamepads();
        const padIndex = pads.findIndex((pad) => pad !== null && padStateFromGamepad(pad) !== null);
        void this.guest.request(offer.host, Math.max(0, padIndex), false, this.padType());
    };

    public requestControl = (share: string): void => {
        const offer = this.visibleOffers().find((candidate) => candidate.identity === share);
        if (!offer?.control) return;
        const pads = this.gamepads();
        const padIndex = pads.findIndex((pad) => pad !== null && padStateFromGamepad(pad) !== null);
        void this.guest.request(offer.host, Math.max(0, padIndex), true, this.padType());
    };

    /**
     * The controller type a player asks for: the person's choice, else the kind of the first controller the app can
     * read, so a PlayStation controller shows its own button names in the game.
     */
    private padType(): RemotePlayPadType {
        if (this.chosenPadType) return this.chosenPadType;
        const pad = this.gamepads().find((candidate) => candidate !== null && padStateFromGamepad(candidate) !== null);
        return pad?.id && PLAYSTATION_PAD.test(pad.id) ? "dualshock4" : "xbox360";
    }

    public setPadType = (padType: RemotePlayPadType): void => {
        this.chosenPadType = padType;
        try {
            localStorage.setItem(PAD_TYPE_KEY, padType);
        } catch {
            // The choice still applies to this call when storage is unavailable.
        }
        this.snapshot.merge({ padType });
    };

    public setControlCaptured = (captured: boolean): void => {
        this.motionRest = { x: 0, y: 0, wheel: 0, hwheel: 0 };
        this.guest.setCaptured(captured);
    };

    public controlKey = (code: string, down: boolean): void => {
        const usage = usageOfCode(code);
        if (usage !== null) this.guest.deskKey(usage, down);
    };

    public controlButton = (button: number, down: boolean): void => {
        const bit = buttonOfMouseButton(button);
        if (bit) this.guest.deskButton(bit, down);
    };

    public controlPoint = (point: { x: number; y: number } | undefined): void => {
        this.guest.deskPoint(point);
    };

    public controlMove = (dx: number, dy: number): void => {
        const rest = this.motionRest;
        const x = rest.x + dx;
        const y = rest.y + dy;
        const whole = { x: Math.trunc(x), y: Math.trunc(y) };
        rest.x = x - whole.x;
        rest.y = y - whole.y;
        if (whole.x || whole.y) this.guest.deskMove(whole.x || 0, whole.y || 0);
    };

    public controlWheel = (deltaX: number, deltaY: number, deltaMode: number): void => {
        const scale = WHEEL_SCALE[deltaMode] ?? WHEEL_SCALE[0];
        const rest = this.motionRest;
        // Scrolling down reports a positive delta; a wheel turned down is negative.
        const wheel = rest.wheel - deltaY * scale;
        const hwheel = rest.hwheel + deltaX * scale;
        const whole = { wheel: Math.trunc(wheel), hwheel: Math.trunc(hwheel) };
        rest.wheel = wheel - whole.wheel;
        rest.hwheel = hwheel - whole.hwheel;
        // A whole unit or nothing: never a negative zero.
        if (whole.wheel || whole.hwheel) this.guest.deskWheel(whole.wheel || 0, whole.hwheel || 0);
    };

    public setVoiceOverlay = (voiceOverlay: RemotePlayVoiceOverlay): void => {
        try {
            localStorage.setItem(VOICE_OVERLAY_KEY, voiceOverlay);
        } catch {
            // Without storage the choice lasts until the app restarts.
        }
        this.snapshot.merge({ voiceOverlay });
    };

    /** How this device sends its games straight to players. */
    private streamSettings: StreamSettings = storedStreamSettings();
    private readonly codecs: readonly string[] = sendableCodecs();

    public setStreamSettings = (change: Partial<RemotePlayStreamSettings>): void => {
        const next = validStreamSettings({ ...this.streamSettings, ...change });
        this.streamSettings = next;
        try {
            localStorage.setItem(STREAM_SETTINGS_KEY, JSON.stringify(next));
        } catch {
            // Without storage the choice lasts until the app restarts.
        }
        void this.host?.applySettings();
        this.refresh();
    };

    public toggleStatsOverlay = (): void => {
        const statsOverlay = !this.snapshot.current.statsOverlay;
        try {
            localStorage.setItem(STATS_OVERLAY_KEY, statsOverlay ? "on" : "off");
        } catch {
            // Without storage the choice lasts until the app restarts.
        }
        this.snapshot.merge({ statsOverlay });
    };

    public cancelRequest = (): void => {
        this.guest.cancel();
    };

    public leaveGame = (): void => {
        this.guest.leave();
    };

    public dismiss = (): void => {
        this.guest.dismiss();
    };
}
