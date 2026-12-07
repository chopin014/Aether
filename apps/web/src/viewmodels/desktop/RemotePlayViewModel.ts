/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import {
    BaseViewModel,
    type RemotePlayGuestState,
    type RemotePlayHostState,
    type RemotePlayPerson,
    type RemotePlayDriverState,
    type RemotePlayUnavailableReason,
    type RemotePlayViewActions,
    type RemotePlayViewSnapshot,
} from "@element-hq/web-shared-components";
import type { RemotePlayDriverInstallResult, RemotePlayPadApi, RemotePlayPadEvent } from "shared-types";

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
    type DeviceTrust,
    type PendingRequest,
} from "../../activities/remote-play/RemotePlayHost";
import { padStateFromGamepad, type GamepadLike } from "../../activities/remote-play/RemotePlayPad";
import type { Device } from "../../activities/remote-play/RemotePlaySeats";
import { Routes } from "../../activities/remote-play/RemotePlayTransport";

interface Props {
    client: MatrixClient;
    call: ElementCall;
}

/** A finished game's message goes away by itself after this long. */
const ENDED_MESSAGE_MS = 8_000;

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

    private readonly control: RemotePlayControl;
    private readonly routes: Routes;
    private readonly guest: RemotePlayGuest;
    private host: RemotePlayHost | null = null;
    /** Why the last attempt to host failed, until the next attempt. */
    private unavailable: RemotePlayUnavailableReason | null = null;
    private starting = false;
    /** Installing the missing controller driver, while it is missing. */
    private driver: RemotePlayDriverState = "ready";
    /** Whether the driver installer finished, so a driver still missing needs a restart rather than another install. */
    private driverInstalled = false;
    private stopPadEvents?: () => void;
    private joinTarget: string | null = null;
    /** What each stage showing this call shows of remote screen shares; a button press only joins one of these. */
    private readonly shownByStage = new Set<readonly string[]>();
    /** Windows other than this one showing the call, such as a popped-out stage. */
    private readonly stageWindows = new Set<Window>();
    private focusTimer?: ReturnType<typeof setTimeout>;
    private endedTimer?: ReturnType<typeof setTimeout>;
    private lastGuestPhase?: GuestPhase;
    private readonly notifications = new Map<string, Notification>();

    public constructor(props: Props) {
        super(props, { host: null, requests: [], guests: {} });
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
        this.guest = new RemotePlayGuest({
            control: this.control,
            routes: this.routes,
            gamepads: this.gamepads,
            self: { userId: props.client.getUserId() ?? "", deviceId: props.client.getDeviceId() ?? "" },
        });
        this.disposables.track(() => this.guest.dispose());
        this.disposables.trackListener(this.guest, GuestEvent.Changed, this.onGuestChanged);

        this.disposables.trackListener(call, CallEvent.RemotePlayTransport, this.bindTransport);
        this.disposables.trackListener(call, CallEvent.ScreenShare, this.onScreenShare);
        this.disposables.track(this.watchWindow(window));
        this.disposables.track(() => {
            clearTimeout(this.endedTimer);
            clearTimeout(this.focusTimer);
        });
        this.disposables.track(this.stopHosting);
        // Last: the guest and host above still tell the other side they are going.
        this.disposables.track(() => this.control.dispose());
        this.guest.setFocused(typeof document === "undefined" || this.hasFocus());
        this.bindTransport();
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
        for (const name of WINDOW_EVENTS) target.addEventListener(name, onEvent);
        return () => {
            for (const name of WINDOW_EVENTS) target.removeEventListener(name, onEvent);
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

    private readonly onFocus = (): void => {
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
        // A game share ends with the screen share: every player's controller goes with it.
        if (!this.props.call.screenShare.sharing && this.host) this.stopHosting();
        else this.refresh();
    };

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
        this.refresh();
    };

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
                phase: seat.phase,
            })),
        };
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
        const joinable = phase.kind === "idle" ? this.joinableOffers() : [];
        const pressTarget = hasController && joinable.length === 1 ? joinable[0].identity : null;
        for (const offer of this.visibleOffers()) {
            states[offer.identity] = {
                kind: "offer",
                open: offer.open,
                full: offer.players.length + 1 >= offer.seats,
                hasController,
                pressToJoin: offer.identity === pressTarget,
                busy,
            };
        }
        switch (phase.kind) {
            case "requesting":
                states[this.shareOf(phase.host)] = {
                    kind: "requesting",
                    hostName: this.person(phase.host.userId).displayName,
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
        this.snapshot.merge({
            host: this.hostState(),
            requests: (this.host?.requests ?? []).map((request) => ({
                ...this.person(request.from.userId),
                id: request.requestId,
                trust: request.trust,
            })),
            guests: this.guestStates(),
        });
        this.updateJoinGesture();
    };

    /** Offers that a button press would ask to join: open, with a free seat, and shown on the stage. */
    private joinableOffers(): HostOffer[] {
        return this.visibleOffers().filter(
            (offer) =>
                offer.open &&
                offer.players.length + 1 < offer.seats &&
                [...this.shownByStage].some((shares) => shares.includes(offer.identity)),
        );
    }

    public showShares = (shares: readonly string[]): (() => void) => {
        // Each stage's list is its own, even when two stages show the same shares.
        const entry = [...shares];
        this.shownByStage.add(entry);
        this.refresh();
        return () => {
            if (this.shownByStage.delete(entry) && !this.isDisposed) this.refresh();
        };
    };

    /**
     * While exactly one sharer on the stage takes players and this device is not playing, any button pressed on a
     * controller asks that sharer to play. With several, the person picks one with its button; with none shown, a
     * press asks nobody.
     */
    private updateJoinGesture(): void {
        const joinable = this.guest.phase.kind === "idle" ? this.joinableOffers() : [];
        const target = joinable.length === 1 ? joinable[0].host : null;
        const key = target ? `${target.userId}|${target.deviceId}` : null;
        if (key === this.joinTarget) return;
        this.joinTarget = key;
        if (!target) {
            this.guest.watchForJoin(false);
            return;
        }
        this.guest.watchForJoin(true, (padIndex) => void this.guest.request(target, padIndex));
    }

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
        this.refresh();
    };

    private onPadEvent(host: RemotePlayHost, sink: DesktopPadSink, event: RemotePlayPadEvent): void {
        if (event.type === "lost") host.controllersLost();
        // Only a failure of the seat's current controller ends it, not one of a controller closed since.
        else if (event.type === "failed" && sink.isCurrent(event.seat, event.id)) host.controllerFailed(event.seat);
        else if (event.type === "rested" && sink.isCurrent(event.seat, event.id)) host.controllerRested(event.seat);
    }

    public startHosting = async (): Promise<void> => {
        const pads = this.pads;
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
        // The share may have stopped while the controllers were checked.
        if (this.unavailable || this.host || this.isDisposed || !this.props.call.screenShare.sharing) {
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
        const host = new RemotePlayHost({
            control: this.control,
            routes: this.routes,
            sink,
            trustOf: this.trustOf,
        });
        host.on(HostEvent.Changed, this.onHostChanged);
        host.on(HostEvent.Requested, this.onRequested);
        this.host = host;
        this.stopPadEvents = pads.onEvent((event) => this.onPadEvent(host, sink, event));
        host.setTransport(this.props.call.remotePlayTransport);
        this.refresh();
    }

    public stopHosting = (): void => {
        const host = this.host;
        this.host = null;
        this.stopPadEvents?.();
        this.stopPadEvents = undefined;
        if (host) {
            host.off(HostEvent.Changed, this.onHostChanged);
            host.off(HostEvent.Requested, this.onRequested);
            host.stop();
        }
        for (const notification of this.notifications.values()) notification.close();
        this.notifications.clear();
        this.refresh();
    };

    public setOpen = (open: boolean): void => {
        this.host?.setOpen(open);
    };

    public setPaused = (paused: boolean): void => {
        this.host?.setPaused(paused);
        this.refresh();
    };

    public allow = (requestId: string): void => {
        void this.host?.allow(requestId);
    };

    public decline = (requestId: string): void => {
        void this.host?.decline(requestId);
    };

    public removePlayer = (grantId: string): void => {
        this.host?.remove(grantId);
    };

    public requestToPlay = (share: string): void => {
        // Checked again now: the share on screen must still be the device that offers.
        const offer = this.visibleOffers().find((candidate) => candidate.identity === share);
        if (!offer) return;
        // The first controller the app can read plays; a button press picks one instead.
        const pads = this.gamepads();
        const padIndex = pads.findIndex((pad) => pad !== null && padStateFromGamepad(pad) !== null);
        void this.guest.request(offer.host, Math.max(0, padIndex));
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
