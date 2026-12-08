import type { RemotePlayCursor, RemotePlayCursorShape } from "shared-types";
import { decodeBase64, TypedEventEmitter } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import type { RemotePlayClipboardValue, RemotePlayPadType, RemotePlayPermissions } from "shared-types";

import { PacketKind, RemotePlayChannel, type RumbleState, type SeatStatus } from "./RemotePlayChannel";
import { ControlEvent, type ControlLink } from "./RemotePlayControl";
import {
    deskOnlyLetsGo,
    hasKey,
    NEUTRAL_DESK,
    permittedDesk,
    releasedDesk,
    sameDeskState,
    withKey,
    type DeskState,
} from "./RemotePlayDesk";
import {
    isPadResting,
    NEUTRAL_PAD,
    onlyLetsGo,
    padStateFromGamepad,
    pressedControls,
    samePadState,
    type GamepadLike,
    type PadState,
} from "./RemotePlayPad";
import {
    defaultPermissions,
    fitsClipboard,
    OFFER_EXPIRY_MS,
    OFFER_INTERVAL_MS,
    parseOffer,
    parseCursorUpdate,
    type CursorUpdate,
    randomId,
    type ControlMessage,
    type DenyReason,
    type EndReason,
    type OfferPlayer,
    type PermissionsMessage,
    type ClipboardMessage,
    type StreamMessage,
} from "./RemotePlayProtocol";
import { LOST_SEAT_MS, sameDevice, type Device } from "./RemotePlaySeats";
import { GuestStream, StreamEvent, type StreamOptions, type StreamStats } from "./RemotePlayStream";
import type { RemotePlayTransport, Routes, TransportEventKind } from "./RemotePlayTransport";

/** A host offering seats, from its latest announcement. */
export interface HostOffer {
    readonly host: Device;
    /** The host's media identity, which its screen share has too. */
    readonly identity: string;
    readonly session: string;
    readonly open: boolean;
    readonly seats: number;
    readonly players: readonly OfferPlayer[];
    /** Whether the host could give someone their keyboard and mouse now. */
    readonly control: boolean;
}

/** Why the guest is not playing any more. */
/** Timeout: the host never answered. Unreachable: the request could not be sent. */
export type GuestEndReason = DenyReason | EndReason | "timeout" | "unreachable" | "host_left";

export type GuestPhase =
    | { readonly kind: "idle" }
    | {
          readonly kind: "requesting";
          readonly host: Device;
          readonly requestId: string;
          /** Whether the request asks for the keyboard and mouse too. */
          readonly control: boolean;
      }
    | {
          readonly kind: "playing";
          readonly host: Device;
          readonly seat: number;
          readonly grantId: string;
          /** What the host does with this input; null until the host first answers. */
          readonly status: SeatStatus | null;
          /** The round trip from this controller to the host's virtual one and back, in milliseconds. */
          readonly roundTripMs: number | null;
          /** Whether the chosen controller is connected. */
          readonly controllerConnected: boolean;
          /** Whether the host has not answered for a while. */
          readonly stalled: boolean;
          /** Whether this device's call media dropped and is coming back; the game goes on once it does. */
          readonly reconnecting: boolean;
          /** Whether the host gave this guest their keyboard and mouse too. */
          readonly control: boolean;
          /** Whether this device's keyboard and mouse go to the host right now. */
          readonly captured: boolean;
          readonly permissions?: RemotePlayPermissions;
          readonly clipboardEnabled?: boolean;
          readonly cursor?: RemotePlayCursor;
      }
    | { readonly kind: "ended"; readonly host: Device; readonly reason: GuestEndReason };

/** Controllers are read this often while playing. */
export const POLL_MS = 8;
/** An unchanged state is sent again this often, which also tells the host the guest is still there. */
export const HEARTBEAT_MS = 40;
/** A motor keeps running for at most this long after the last packet. */
const RUMBLE_DURATION_MS = 180;

/** A changed state is sent this many more times, on the next polls, in case a packet is lost. */
const REPEATS = 2;
/** The host should answer a request within this time. */
export const REQUEST_TIMEOUT_MS = 35_000;
/** The host answers states every 200 ms; this much silence means trouble. */
const STALL_MS = 1500;
/**
 * With no answer from the host for this long, the game is given up: the host or the seat is gone. The host's media
 * may be reconnecting meanwhile; it keeps a silent seat for {@link LOST_SEAT_MS}, so a game that comes back in time
 * goes on. When this device's media dropped too, the host may have heard nothing either, so the guest waits for the
 * whole time the host keeps the seat.
 */
export const ACK_TIMEOUT_MS = LOST_SEAT_MS - 5000;
/** How often to look for a button press that asks to play. */
const JOIN_WATCH_MS = 50;
/** Pointer movement goes out at most this often; key and button changes go at once. */
export const MOTION_INTERVAL_MS = 4;

export enum GuestEvent {
    Changed = "changed",
}

type Events = {
    [GuestEvent.Changed]: () => void;
};

export interface GuestDeps {
    control: ControlLink;
    routes: Routes;
    /** The Gamepad API's controllers, `navigator.getGamepads()` in the app. */
    gamepads: () => readonly (GamepadLike | null)[];
    /** This device. */
    self: Device;
    /** Settings for a direct connection to the host; without them, games go through the call only. */
    streamOptions?: () => StreamOptions;
    now?: () => number;
    clipboard?: {
        access: (id: string, enabled: boolean) => void;
        read: (id: string) => Promise<RemotePlayClipboardValue | null>;
        write: (id: string, text: string) => boolean | Promise<boolean>;
        notice: (notice: "received" | "too_large") => void;
    };
}

/** A grant whose keys are being made. */
interface Granting {
    readonly grantId: string;
    readonly host: Device;
    /** The share it belongs to, which a later request may have replaced by the time it is handed back. */
    readonly session: string;
    /** Why it ended, if the host took it back meanwhile. */
    revoked?: GuestEndReason;
    /** Whether this device already gave the seat back. */
    handedBack?: boolean;
}

interface Playing {
    readonly host: Device;
    readonly session: string;
    readonly seat: number;
    readonly grantId: string;
    readonly channel: RemotePlayChannel;
    readonly padIndex: number;
    readonly touchpad: boolean;
    readonly startedAt: number;
    status: SeatStatus | null;
    roundTripMs: number | null;
    controllerConnected: boolean;
    actuator?: NonNullable<GamepadLike["vibrationActuator"]>;
    rumbleEpoch: number;
    /** When the host last answered, or the game started. */
    lastAckAt: number;
    /**
     * Whether this device's call media dropped since the host last answered. The host then waits out its whole
     * {@link LOST_SEAT_MS} for this device, and so does this device for the host.
     */
    droppedSinceAck: boolean;
    /** Whether this device's call media dropped and is reconnecting. */
    offline: boolean;
    lastSent: PadState;
    /** The last state the transport took, as opposed to one still being sealed that may yet be dropped. */
    lastHanded: PadState;
    /** Counts states handed to the transport, so an older one finishing late does not replace {@link lastHanded}. */
    handOrder: number;
    lastSentAt: number;
    repeats: number;
    /** Packets being sealed. Only one at a time, except a resting state that must go at once. */
    inFlight: number;
    /**
     * Whether the controller has been seen at rest, connected and with the app focused, since the game started or
     * since it last lost focus or was unplugged. Until it has, only a resting state is sent, so a button held across
     * one of those never reaches the game.
     */
    armed: boolean;
    /** Changes whenever the controller stops being usable; a press sealed before that is not sent. */
    epoch: number;
    /** The keyboard and mouse, when the host gave this guest control. */
    desk: DeskStream | null;
    permissions: RemotePlayPermissions;
    readonly granular: boolean;
    revision: number;
    clipboardEnabled: boolean;
    clipboardRead: number;
    clipboardAccess: number;
    clipboardWrite: Promise<void> | null;
    clipboardSent: number;
    clipboardReceived: number;
    lastClipboard: RemotePlayClipboardValue | null;
    /** The direct connection to the host, once one is made. */
    direct: GuestStream | null;
}

/** A guest's keyboard and mouse stream, sent like a controller's, beside it. */
interface DeskStream {
    /** What is held and how far things moved, as the person does it now. */
    current: DeskState;
    /** Whether the stage has the keyboard and mouse; nothing new is held while it does not. */
    captured: boolean;
    cursor?: RemotePlayCursor;
    cursorRevision: number;
    readonly cursorShapes: Map<string, RemotePlayCursorShape>;
    lastSent: DeskState;
    lastHanded: DeskState;
    handOrder: number;
    lastSentAt: number;
    repeats: number;
    inFlight: number;
    /** Changes whenever the keyboard and mouse stop going to the host; a press sealed before that is not sent. */
    epoch: number;
}

/**
 * The guest's side of remote play in one call: sees which hosts offer seats, asks one to play, and while playing
 * streams the chosen controller's state to that host, sealed with the grant's secret.
 */
export class RemotePlayGuest extends TypedEventEmitter<GuestEvent, Events> {
    private readonly offersByIdentity = new Map<string, { offer: HostOffer; at: number }>();
    private transport: RemotePlayTransport | null = null;
    private unsubscribe?: () => void;
    private _phase: GuestPhase = { kind: "idle" };
    private requestPad = 0;
    /** Whether the pending request asks for control. */
    private requestControl = false;
    private requestSession = "";
    private requestTimer?: ReturnType<typeof setTimeout>;
    private expiryTimer?: ReturnType<typeof setTimeout>;
    private playing: Playing | null = null;
    /** A grant whose keys are being made, and why it ended if the host took it back meanwhile. */
    private granting: Granting | null = null;
    private readonly earlyPermissions = new Map<string, PermissionsMessage>();
    /** Requests this device took back: a grant for one that arrives anyway is given straight back. */
    private readonly cancelledRequests = new Set<string>();
    /** Seats the asked host took back before their grant arrived, by grant id: the two can overtake each other. */
    private readonly earlyRevokes = new Map<string, GuestEndReason>();
    /** A direct connection offer that arrived while its grant's keys were being made. */
    private earlyStream: { readonly host: Device; readonly message: StreamMessage } | null = null;
    private pollTimer?: ReturnType<typeof setInterval>;
    private joinTimer?: ReturnType<typeof setInterval>;
    /** What was pressed on each controller at the join watch's last look. */
    private joinPressed = new Map<number, number>();
    /** Whether the app has focus, or focus is moving between the app's windows and not settled yet. */
    private focus: "focused" | "moving" | "unfocused" = "focused";
    private disposed = false;
    /**
     * Changes whenever this device's call media drops or moves to a new room. A packet sealed or opened across such a
     * change belongs to the old connection: a press is not sent, and an answer does not count.
     */
    private mediaGeneration = 0;
    /** Where the host's stream is shown with the least delay, so it is undone there even if the host has gone. */
    private lowLatency: { transport: RemotePlayTransport; identity: string } | null = null;
    /** Where the call stopped sending the host's picture because it comes straight from the host. */
    private quiet: { transport: RemotePlayTransport; identity: string; sound: boolean } | null = null;
    private readonly now: () => number;

    public constructor(private readonly deps: GuestDeps) {
        super();
        this.now = deps.now ?? ((): number => performance.now());
        deps.control.on(ControlEvent.Message, this.onControl);
    }

    /**
     * Says when the oldest offer expires, so a host whose last announcement was lost stops being shown on time
     * rather than at the next unrelated change.
     */
    private watchExpiry(): boolean {
        clearTimeout(this.expiryTimer);
        this.expiryTimer = undefined;
        const now = this.now();
        let expired = false;
        for (const [identity, { at }] of this.offersByIdentity) {
            if (now - at < OFFER_EXPIRY_MS) continue;
            this.offersByIdentity.delete(identity);
            expired = true;
        }
        if (this.disposed || this.offersByIdentity.size === 0) return expired;
        const oldest = Math.min(...[...this.offersByIdentity.values()].map(({ at }) => at));
        this.expiryTimer = setTimeout(
            () => {
                if (this.watchExpiry()) this.emit(GuestEvent.Changed);
            },
            oldest + OFFER_EXPIRY_MS - now,
        );
        return expired;
    }

    public get phase(): GuestPhase {
        return this._phase;
    }

    /** Hosts currently offering seats to this device, freshest first. */
    public get offers(): HostOffer[] {
        const now = this.now();
        return [...this.offersByIdentity.values()]
            .filter(({ at }) => now - at < OFFER_EXPIRY_MS)
            .sort((a, b) => b.at - a.at)
            .map(({ offer }) => offer);
    }

    public offerFrom(host: Device): HostOffer | undefined {
        return this.offers.find((offer) => sameDevice(offer.host, host));
    }

    private setPhase(phase: GuestPhase): void {
        this._phase = phase;
        this.emit(GuestEvent.Changed);
    }

    public setTransport(transport: RemotePlayTransport | null): void {
        if (transport === this.transport) return;
        if (!transport) {
            // The call's media is gone. A game ends while its last resting states can still go out; a request, and a
            // grant whose keys are being made, are taken back.
            const playing = this.playing;
            if (playing) {
                this.end(playing.host, "host_left");
                this.handBack(playing.host, playing.session, playing.grantId);
            }
            this.cancel();
        }
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        this.setLowLatency(false);
        this.transport = transport;
        this.mediaGeneration++;
        this.setLowLatency(true);
        this.updateQuiet();
        if (transport) {
            this.unsubscribe = transport.subscribe(this.onTransport);
            // A new transport may already be connected, or not yet: a game follows what it says now.
            this.mediaChanged(transport.connected);
        } else {
            this.offersByIdentity.clear();
            this.watchExpiry();
        }
        this.emit(GuestEvent.Changed);
    }

    private readonly onTransport = (kind: TransportEventKind, payload: Uint8Array | null, identity: string): void => {
        if (kind === "online" || kind === "offline") {
            this.mediaChanged(kind === "online");
            return;
        }
        if (kind === "reset") {
            this.mediaGeneration++;
            if (this.playing) this.stopRumble(this.playing);
            return;
        }
        if (kind === "left") {
            if (this.playing && this.deps.routes.identityOf(this.playing.host) === identity)
                this.stopRumble(this.playing);
            if (this.offersByIdentity.delete(identity)) {
                this.watchExpiry();
                this.emit(GuestEvent.Changed);
            }
            return;
        }
        if (!payload) return;
        if (kind === "offer") this.takeOffer(payload, identity);
        else if (kind === "input") void this.takeHostPacket(payload, identity);
    };

    /**
     * This device's call media dropped or came back. A game waits for it: nothing is sent meanwhile, so the host
     * rests the controller, and once back the current state goes out at once. Anything still being sealed or opened
     * from before the drop is void.
     */
    private mediaChanged(online: boolean): void {
        if (!online) this.mediaGeneration++;
        const playing = this.playing;
        if (!playing || playing.offline === !online) return;
        playing.offline = !online;
        if (!online) this.stopRumble(playing);
        if (online) playing.repeats = REPEATS + 1;
        if (online && playing.desk) playing.desk.repeats = REPEATS + 1;
        else playing.droppedSinceAck = true;
        this.publishPlaying();
        if (online) this.poll();
    }

    private takeOffer(payload: Uint8Array, identity: string): void {
        const offer = parseOffer(payload);
        const host = this.deps.routes.deviceOf(identity);
        if (!offer || !host) return;
        const entry: HostOffer = {
            host,
            identity,
            session: offer.session,
            open: offer.open,
            seats: offer.seats,
            players: offer.players,
            control: offer.control,
        };
        this.offersByIdentity.set(identity, { offer: entry, at: this.now() });
        this.watchExpiry();
        // A host that stopped hosting has ended any game with it, in case its message saying so is lost. An
        // announcement sent just before the grant can arrive after it, so a new game waits for a later one.
        const playing = this.playing;
        if (playing && sameDevice(playing.host, host) && this.now() - playing.startedAt > OFFER_INTERVAL_MS) {
            const { userId, deviceId } = this.deps.self;
            const seated = offer.players.some(
                (player) => player.seat === playing.seat && player.user_id === userId && player.device_id === deviceId,
            );
            if (!seated && (!offer.open || offer.session !== playing.session)) this.end(host, "stopped");
        }
        this.emit(GuestEvent.Changed);
    }

    private async takeHostPacket(payload: Uint8Array, identity: string): Promise<void> {
        const playing = this.playing;
        if (!playing || this.deps.routes.identityOf(playing.host) !== identity) return;
        await this.openHostPacket(playing, payload);
    }

    /** Opens a host packet, whichever way it came. */
    private async openHostPacket(playing: Playing, payload: Uint8Array): Promise<void> {
        const generation = this.mediaGeneration;
        const rumbleEpoch = playing.rumbleEpoch;
        const receivedAt = this.now();
        const opened = await playing.channel.open(payload);
        if (!opened || this.playing !== playing || generation !== this.mediaGeneration) return;
        if (opened.kind === PacketKind.Rumble) {
            if (playing.rumbleEpoch === rumbleEpoch) {
                this.playRumble(playing, opened.rumble, RUMBLE_DURATION_MS - (this.now() - receivedAt));
            }
            return;
        }
        if (opened.kind !== PacketKind.Ack) return;
        const nowMs = Math.floor(this.now()) >>> 0;
        const roundTrip = ((nowMs - opened.ack.echo) >>> 0) - opened.ack.held;
        playing.roundTripMs = roundTrip >= 0 && roundTrip < 10_000 ? roundTrip : playing.roundTripMs;
        playing.status = opened.ack.status;
        if (playing.status === "paused") this.stopRumble(playing);
        playing.lastAckAt = this.now();
        playing.droppedSinceAck = playing.offline;
        this.publishPlaying();
    }

    /**
     * Asks a host to play, with the controller at `padIndex` (the one whose button press asked), and with `control`
     * to use their keyboard and mouse too. Only one request or game at a time.
     */
    public async request(
        host: Device,
        padIndex = 0,
        control = false,
        padType: RemotePlayPadType = "xbox360",
    ): Promise<void> {
        const offer = this.offerFrom(host);
        if (!offer?.open || this._phase.kind === "requesting" || this._phase.kind === "playing") return;
        if (control && !offer.control) return;
        const requestId = randomId();
        this.requestPad = padIndex;
        this.requestControl = control;
        this.requestSession = offer.session;
        this.setPhase({ kind: "requesting", host, requestId, control });
        clearTimeout(this.requestTimer);
        this.requestTimer = setTimeout(() => {
            if (!this.isRequesting(requestId)) return;
            // The request may still reach the host late: its grant is given straight back.
            this.takeBack();
            this.end(host, "timeout");
        }, REQUEST_TIMEOUT_MS);
        try {
            await this.deps.control.send(host, {
                op: "request",
                session: offer.session,
                request_id: requestId,
                control,
                pad_type: padType === "dualshock4" ? padType : undefined,
                granular: true,
            });
        } catch (error) {
            logger.warn("Remote play: could not ask to play", error);
            if (!this.isRequesting(requestId)) return;
            this.takeBack();
            this.end(host, "unreachable");
        }
    }

    private playRumble(playing: Playing, { strong, weak }: RumbleState, duration: number): void {
        if (strong === 0 && weak === 0) {
            this.stopRumble(playing);
            return;
        }
        if (
            duration <= 0 ||
            playing.offline ||
            playing.status === "paused" ||
            this.focus !== "focused" ||
            !playing.armed
        )
            return;
        const pad = this.deps.gamepads()[playing.padIndex];
        const actuator = pad?.connected && pad.mapping === "standard" ? pad.vibrationActuator : null;
        if (!actuator) return;
        playing.actuator = actuator;
        // Renew short effects only on fresh packets. A lost release or stalled renderer cannot leave the motors on.
        void actuator
            .playEffect("dual-rumble", {
                duration,
                strongMagnitude: strong / 255,
                weakMagnitude: weak / 255,
            })
            .catch(() => {});
    }

    private stopRumble(playing: Playing): void {
        playing.rumbleEpoch++;
        void playing.actuator?.reset().catch(() => {});
        playing.actuator = undefined;
    }

    private isRequesting(requestId: string): boolean {
        const phase = this._phase;
        return phase.kind === "requesting" && phase.requestId === requestId;
    }

    /** Takes back a request the host has not answered. */
    public cancel(): void {
        if (this._phase.kind !== "requesting") return;
        this.takeBack();
        this.setPhase({ kind: "idle" });
    }

    /**
     * Tells the host a request is taken back, and makes sure a grant for it is given back, whether it is already
     * here with its keys being made or arrives later.
     */
    private takeBack(): void {
        const phase = this._phase;
        if (phase.kind !== "requesting") return;
        clearTimeout(this.requestTimer);
        void this.deps.control
            .send(phase.host, { op: "cancel", session: this.requestSession, request_id: phase.requestId })
            .catch((error) => logger.warn("Remote play: could not cancel a request", error));
        // A grant may already be here, its keys still being made: give its seat back now, while messages still go.
        this.cancelledRequests.add(phase.requestId);
        if (this.cancelledRequests.size > 16)
            this.cancelledRequests.delete(this.cancelledRequests.values().next().value!);
        const granting = this.granting;
        if (granting && !granting.revoked && !granting.handedBack) {
            granting.handedBack = true;
            this.handBack(granting.host, granting.session, granting.grantId);
        }
    }

    /** Stops playing. The controller is released at once; the host is told. */
    public leave(): void {
        const playing = this.playing;
        if (!playing) return;
        this.stopPlaying();
        this.handBack(playing.host, playing.session, playing.grantId);
        this.setPhase({ kind: "idle" });
    }

    /** Clears a finished game's message. */
    public dismiss(): void {
        if (this._phase.kind === "ended") this.setPhase({ kind: "idle" });
    }

    /** Whether the app has focus; without it the controller is held at rest, and the keyboard and mouse let go. */
    public setFocused(focused: boolean): void {
        const focus = focused ? "focused" : "unfocused";
        if (this.focus === focus) return;
        this.focus = focus;
        if (!focused && this.playing) {
            this.release(this.playing);
            if (this.playing.desk) this.releaseDesk(this.playing.desk);
        }
        // Buttons held on coming back were pressed elsewhere: they do not ask to play.
        if (focused) this.joinPressed = this.pressedByPad();
    }

    /**
     * Focus is moving between the app's windows, such as to a popped-out stage, and no window has it yet. Until
     * {@link setFocused} says where it went, the state last sent is held: nothing new is read or sent, nothing asks to
     * play, and a controller only the other window sees is not taken for unplugged.
     */
    public focusMoving(): void {
        if (this.focus !== "focused") return;
        this.focus = "moving";
        // A press still being sealed was read just as focus left: it is not sent. Keys cannot be held across windows.
        if (this.playing) {
            this.playing.epoch++;
            this.stopRumble(this.playing);
            if (this.playing.desk) this.releaseDesk(this.playing.desk);
        }
    }

    /**
     * Whether the stage has this device's keyboard and mouse, so they go to the host. Letting go of them lets go of
     * every key and button on the host at once.
     */
    public setCaptured(captured: boolean): void {
        const desk = this.playing?.desk;
        if (!desk || desk.captured === captured) return;
        if (captured && this.focus !== "focused") return;
        if (!captured) {
            this.releaseDesk(desk);
            return;
        }
        desk.captured = true;
        this.publishPlaying();
    }

    /** A key, by its HID usage, went down or up while captured. */
    public deskKey(usage: number, down: boolean): void {
        if (!this.playing?.permissions.keyboard) return;
        const desk = this.capturedDesk(down);
        if (!desk || hasKey(desk.current.keys, usage) === down) return;
        desk.current = { ...desk.current, keys: withKey(desk.current.keys, usage, down) };
        this.flushDesk(desk);
    }

    /** A mouse button, as a {@link DeskButton} bit, went down or up while captured. */
    public deskButton(button: number, down: boolean): void {
        if (!this.playing?.permissions.mouse) return;
        const desk = this.capturedDesk(down);
        if (!desk) return;
        const buttons = down ? desk.current.buttons | button : desk.current.buttons & ~button;
        if (buttons === desk.current.buttons) return;
        desk.current = { ...desk.current, buttons };
        this.flushDesk(desk);
    }

    /** The pointer moved while captured, in this device's pixels. */
    public deskMove(dx: number, dy: number): void {
        if (!this.playing?.permissions.mouse) return;
        const desk = this.capturedDesk(true);
        if (!desk || (dx === 0 && dy === 0)) return;
        desk.current = {
            ...desk.current,
            absolute: undefined,
            x: (desk.current.x + Math.round(dx)) | 0,
            y: (desk.current.y + Math.round(dy)) | 0,
        };
        if (this.now() - desk.lastSentAt >= MOTION_INTERVAL_MS) this.flushDesk(desk);
    }

    /** Updates or clears the absolute position without changing the running relative totals. */
    public deskPoint(point: DeskState["absolute"]): void {
        const desk = this.capturedDesk(!!point);
        if (!desk) return;
        desk.current = { ...desk.current, absolute: point };
        if (this.now() - desk.lastSentAt >= MOTION_INTERVAL_MS) this.flushDesk(desk);
    }

    /** The wheel turned while captured, in 120ths of a notch; up and right are positive. */
    public deskWheel(wheel: number, hwheel: number): void {
        if (!this.playing?.permissions.mouse) return;
        const desk = this.capturedDesk(true);
        if (!desk || (wheel === 0 && hwheel === 0)) return;
        desk.current = {
            ...desk.current,
            wheel: (desk.current.wheel + Math.round(wheel)) | 0,
            hwheel: (desk.current.hwheel + Math.round(hwheel)) | 0,
        };
        this.flushDesk(desk);
    }

    /** The keyboard and mouse stream, if input may change it now: letting go always may, anything else only while captured. */
    private capturedDesk(adding: boolean): DeskStream | null {
        const desk = this.playing?.desk;
        if (!desk) return null;
        if (adding && (!desk.captured || this.focus !== "focused")) return null;
        return desk;
    }

    /** Sends the keyboard and mouse state now, unless a packet is still being sealed: the next poll sends it then. */
    private flushDesk(desk: DeskStream): void {
        const playing = this.playing;
        if (!playing || playing.desk !== desk || playing.offline) return;
        if (!sameDeskState(desk.current, desk.lastSent)) desk.repeats = REPEATS + 1;
        if (desk.inFlight > 0 || desk.repeats === 0) return;
        desk.repeats--;
        void this.sendDesk(playing, desk, desk.current);
    }

    /** The keyboard and mouse stopped going to the host: every key and button is let go there at once. */
    private releaseDesk(desk: DeskStream, copies = 1, publish = true): void {
        desk.epoch++;
        if (desk.captured) {
            desk.captured = false;
            if (publish) this.publishPlaying();
        }
        desk.current = releasedDesk({ ...desk.current, absolute: undefined });
        desk.repeats = REPEATS + 1 - copies;
        for (let i = 0; i < copies; i++) void this.sendDesk(this.playing, desk, desk.current, true);
    }

    /**
     * The controller stopped being usable: drops any press still being sealed, sends a resting state at once (a few
     * times, as packets can be lost), and waits for the controller to be at rest again before sending anything else.
     */
    private release(playing: Playing, copies = 1, publish = true): void {
        this.stopRumble(playing);
        playing.epoch++;
        if (playing.armed) {
            playing.armed = false;
            if (publish) this.publishPlaying();
        }
        playing.repeats = REPEATS + 1 - copies;
        for (let i = 0; i < copies; i++) void this.sendState(playing, NEUTRAL_PAD, true);
    }

    /** Lets the guest opt into clipboard access on their own device. */
    public setClipboardEnabled(enabled: boolean): void {
        const playing = this.playing;
        if (
            !playing ||
            !this.deps.clipboard ||
            (enabled && !playing.permissions.clipboard) ||
            playing.clipboardEnabled === enabled
        )
            return;
        playing.clipboardEnabled = enabled;
        playing.clipboardRead++;
        playing.clipboardAccess++;
        playing.lastClipboard = null;
        this.deps.clipboard.access(playing.grantId, enabled);
        if (enabled) void this.readClipboard(true);
        this.publishPlaying();
    }

    /** Checks for text copied locally while this guest is sharing their clipboard. */
    public async readClipboard(baseline = false): Promise<void> {
        const playing = this.playing;
        const clipboard = this.deps.clipboard;
        if (!playing?.clipboardEnabled || playing.clipboardWrite || !clipboard) return;
        const request = ++playing.clipboardRead;
        const revision = playing.revision;
        try {
            const local = await clipboard.read(playing.grantId);
            if (
                !local ||
                playing !== this.playing ||
                !playing.clipboardEnabled ||
                request !== playing.clipboardRead ||
                revision !== playing.revision ||
                !this.deps.control.isMember(playing.host)
            )
                return;
            const value = local.tooLarge || !fitsClipboard(local.text) ? ({ tooLarge: true } as const) : local;
            const last = playing.lastClipboard;
            playing.lastClipboard = value;
            if (
                baseline ||
                (!value.tooLarge && value.text === "") ||
                (last &&
                    value.tooLarge === last.tooLarge &&
                    (value.tooLarge || (!last.tooLarge && value.text === last.text)))
            )
                return;
            if (value.tooLarge) {
                clipboard.notice("too_large");
                return;
            }
            await this.deps.control.send(playing.host, {
                op: "clipboard",
                session: playing.session,
                grant_id: playing.grantId,
                revision,
                sequence: ++playing.clipboardSent,
                text: value.text,
            });
        } catch {
            logger.debug("Remote play: could not share clipboard");
        }
    }

    private async receiveClipboard(playing: Playing, message: ClipboardMessage): Promise<void> {
        const clipboard = this.deps.clipboard;
        if (
            !clipboard ||
            !playing.clipboardEnabled ||
            !playing.permissions.clipboard ||
            message.revision !== playing.revision ||
            message.sequence <= playing.clipboardReceived
        )
            return;
        playing.clipboardReceived = message.sequence;
        playing.clipboardRead++;
        const access = playing.clipboardAccess;
        const write = (playing.clipboardWrite ?? Promise.resolve())
            .then(async () => {
                if (
                    playing !== this.playing ||
                    !playing.clipboardEnabled ||
                    playing.clipboardAccess !== access ||
                    message.revision !== playing.revision ||
                    message.sequence !== playing.clipboardReceived ||
                    !this.deps.control.isMember(playing.host)
                )
                    return;
                if (!(await clipboard.write(playing.grantId, message.text))) return;
                if (playing === this.playing && playing.clipboardEnabled && playing.clipboardAccess === access) {
                    playing.lastClipboard = { text: message.text };
                    clipboard.notice("received");
                }
            })
            .catch(() => logger.debug("Remote play: could not write clipboard"));
        playing.clipboardWrite = write;
        await write;
        if (playing.clipboardWrite === write) playing.clipboardWrite = null;
    }

    private applyPermissions(playing: Playing, message: PermissionsMessage): void {
        if (!playing.granular || message.revision <= playing.revision) return;
        const previous = playing.permissions;
        const next = message.permissions;
        playing.revision = message.revision;
        playing.permissions = next;
        if (previous.controller !== next.controller) {
            playing.armed = false;
            playing.epoch++;
            playing.lastSentAt = -Infinity;
        }
        if (!next.keyboard && !next.mouse) {
            playing.desk = null;
        } else if (!playing.desk) {
            playing.desk = this.newDesk();
        } else if (previous.keyboard !== next.keyboard || previous.mouse !== next.mouse) {
            const desk = playing.desk;
            desk.current = permittedDesk(desk.current, next);
            desk.epoch++;
            desk.repeats = REPEATS + 1;
        }
        if (!next.clipboard) this.setClipboardEnabled(false);
        this.publishPlaying();
    }

    private newDesk(): DeskStream {
        return {
            current: NEUTRAL_DESK,
            captured: false,
            cursorRevision: 0,
            cursorShapes: new Map(),
            lastSent: NEUTRAL_DESK,
            lastHanded: NEUTRAL_DESK,
            handOrder: 0,
            lastSentAt: -Infinity,
            repeats: 0,
            inFlight: 0,
            epoch: 0,
        };
    }

    private readonly onControl = (message: ControlMessage, from: Device): void => {
        if (this.disposed) return;
        const phase = this._phase;
        if (message.op === "permissions" || message.op === "clipboard" || message.op === "cursor") {
            const playing = this.playing;
            if (
                playing?.grantId === message.grant_id &&
                playing.session === message.session &&
                sameDevice(playing.host, from) &&
                this.deps.control.isMember(from)
            ) {
                if (message.op === "permissions") this.applyPermissions(playing, message);
                else if (message.op === "clipboard") void this.receiveClipboard(playing, message);
                else this.takeCursor(playing, message.cursor);
            } else if (
                message.op === "permissions" &&
                phase.kind === "requesting" &&
                this.requestSession === message.session &&
                sameDevice(phase.host, from) &&
                message.revision > (this.earlyPermissions.get(message.grant_id)?.revision ?? 0)
            ) {
                this.earlyPermissions.set(message.grant_id, message);
                const oldest = this.earlyPermissions.keys().next();
                if (this.earlyPermissions.size > 16 && !oldest.done) this.earlyPermissions.delete(oldest.value);
            }
            return;
        }
        if (message.op === "stream") {
            if (message.sdp_type !== "offer") return;
            const playing = this.playing;
            if (playing?.grantId === message.grant_id && sameDevice(playing.host, from)) {
                if (message.restart) void this.restartStream(playing, message);
                else void this.answerStream(playing, message);
            } else if (
                !message.restart &&
                this.granting?.grantId === message.grant_id &&
                sameDevice(this.granting.host, from)
            ) {
                this.earlyStream = { host: from, message };
            }
            return;
        }
        if (message.op === "grant" && this.cancelledRequests.delete(message.request_id)) {
            this.handBack(from, message.session, message.grant_id);
            return;
        }
        if (message.op === "grant" || message.op === "deny") {
            if (
                phase.kind !== "requesting" ||
                phase.requestId !== message.request_id ||
                message.session !== this.requestSession ||
                !sameDevice(phase.host, from)
            ) {
                return;
            }
            if (message.op === "deny") {
                this.end(from, message.reason);
                return;
            }
            const revoked = this.earlyRevokes.get(message.grant_id);
            if (revoked) {
                this.earlyRevokes.delete(message.grant_id);
                this.end(from, revoked);
                return;
            }
            // The request still times out while the keys are made: a game never starts after the guest gave up.
            this.granting = { grantId: message.grant_id, host: from, session: message.session };
            const requestId = phase.requestId;
            this.startPlaying(
                from,
                message.seat,
                message.grant_id,
                message.secret,
                requestId,
                message.control && this.requestControl,
                message.pad_type === "dualshock4",
                message.permissions,
            ).catch((error) => {
                logger.warn("Remote play: could not set up a granted seat", error);
                if (!this.isRequesting(requestId)) return;
                this.takeBack();
                this.end(from, "unreachable");
            });
            return;
        }
        if (message.op === "revoke") {
            const playing = this.playing;
            if (playing?.grantId === message.grant_id && sameDevice(playing.host, from)) {
                this.end(from, message.reason);
            } else if (this.granting?.grantId === message.grant_id && sameDevice(this.granting.host, from)) {
                this.granting.revoked = message.reason;
            } else if (
                phase.kind === "requesting" &&
                sameDevice(phase.host, from) &&
                message.session === this.requestSession
            ) {
                this.earlyRevokes.set(message.grant_id, message.reason);
                if (this.earlyRevokes.size > 16) this.earlyRevokes.delete(this.earlyRevokes.keys().next().value!);
            }
        }
    };

    private async startPlaying(
        host: Device,
        seat: number,
        grantId: string,
        secret: string,
        requestId: string,
        control: boolean,
        touchpad: boolean,
        initial?: RemotePlayPermissions,
    ): Promise<void> {
        const channel = await RemotePlayChannel.create("guest", decodeBase64(grantId), decodeBase64(secret));
        const granting = this.granting?.grantId === grantId ? this.granting : null;
        if (granting) this.granting = null;
        const phase = this._phase;
        // The request may have been cancelled while the keys were made: hand the seat straight back.
        if (this.disposed || phase.kind !== "requesting" || phase.requestId !== requestId) {
            if (granting && !granting.revoked && !granting.handedBack) {
                this.handBack(host, granting.session, grantId);
            }
            return;
        }
        // Or the host took it back.
        if (granting?.revoked) {
            this.end(host, granting.revoked);
            return;
        }
        clearTimeout(this.requestTimer);
        this.playing = {
            host,
            session: granting?.session ?? this.requestSession,
            seat,
            grantId,
            channel,
            padIndex: this.requestPad,
            touchpad,
            startedAt: this.now(),
            status: null,
            roundTripMs: null,
            controllerConnected: true,
            rumbleEpoch: 0,
            lastAckAt: this.now(),
            droppedSinceAck: this.transport?.connected === false,
            offline: this.transport?.connected === false,
            lastSent: NEUTRAL_PAD,
            lastHanded: NEUTRAL_PAD,
            handOrder: 0,
            lastSentAt: -Infinity,
            repeats: 0,
            inFlight: 0,
            armed: false,
            epoch: 0,
            permissions: initial ?? defaultPermissions(control),
            granular: !!initial,
            revision: 0,
            clipboardEnabled: false,
            clipboardRead: 0,
            clipboardAccess: 0,
            clipboardWrite: null,
            clipboardSent: 0,
            clipboardReceived: 0,
            lastClipboard: null,
            desk: (initial ? initial.keyboard || initial.mouse : control) ? this.newDesk() : null,
            direct: null,
        };
        const permissions = this.earlyPermissions.get(grantId);
        this.earlyPermissions.clear();
        if (permissions?.session === this.playing.session) this.applyPermissions(this.playing, permissions);
        this.setLowLatency(true);
        this.publishPlaying();
        this.pollTimer = setInterval(this.poll, POLL_MS);
        const early = this.earlyStream;
        this.earlyStream = null;
        if (early?.message.grant_id === grantId && sameDevice(early.host, host)) {
            void this.answerStream(this.playing, early.message);
        }
    }

    /** Answers the host's offer of a direct connection. Until it works, and if it never does, the call carries all. */
    private async answerStream(playing: Playing, message: StreamMessage): Promise<void> {
        const options = this.deps.streamOptions?.();
        if (!options) return;
        let made: Awaited<ReturnType<typeof GuestStream.answer>>;
        try {
            made = await GuestStream.answer(message.sdp, options);
        } catch (error) {
            logger.warn("Remote play: could not answer a direct connection", error);
            return;
        }
        if (this.playing !== playing || this.disposed) {
            made.stream.close();
            return;
        }
        // A host that offers again replaces its connection.
        playing.direct?.close();
        const stream = made.stream;
        playing.direct = stream;
        // These listeners go with the connection: closing it removes them all.
        /* oxlint-disable element-web/no-leaked-emitter-listener */
        stream.on(StreamEvent.Packet, (packet) => {
            if (this.playing === playing && playing.direct === stream) void this.openHostPacket(playing, packet);
        });
        stream.on(StreamEvent.Cursor, (message) => {
            if (this.playing !== playing || playing.direct !== stream) return;
            try {
                const cursor = parseCursorUpdate(JSON.parse(message));
                if (cursor) this.takeCursor(playing, cursor);
            } catch {
                // Ignore malformed messages.
            }
        });
        stream.on(StreamEvent.Changed, () => {
            if (this.playing !== playing) return;
            this.updateQuiet();
            this.emit(GuestEvent.Changed);
        });
        stream.on(StreamEvent.Closed, () => {
            if (playing.direct !== stream) return;
            playing.direct = null;
            this.stopRumble(playing);
            if (this.playing !== playing) return;
            this.updateQuiet();
            this.emit(GuestEvent.Changed);
        });
        /* oxlint-enable element-web/no-leaked-emitter-listener */
        try {
            await this.deps.control.send(playing.host, {
                op: "stream",
                session: playing.session,
                grant_id: playing.grantId,
                sdp_type: "answer",
                sdp: made.sdp,
            });
        } catch (error) {
            logger.warn("Remote play: could not answer a direct connection", error);
            stream.close();
        }
    }

    /**
     * Takes the host's new route for the direct connection, after the old one dropped. Without a connection to carry
     * on, there is nothing to restart: the host makes a new one once it notices.
     */
    private async restartStream(playing: Playing, message: StreamMessage): Promise<void> {
        const stream = playing.direct;
        if (!stream || stream.isClosed) return;
        let sdp: string;
        try {
            sdp = await stream.renegotiate(message.sdp);
        } catch (error) {
            logger.warn("Remote play: could not take a new route for the direct connection", error);
            stream.close();
            return;
        }
        if (this.playing !== playing || playing.direct !== stream || stream.isClosed) return;
        await this.deps.control
            .send(playing.host, {
                op: "stream",
                session: playing.session,
                grant_id: playing.grantId,
                sdp_type: "answer",
                sdp,
            })
            .catch((error) => logger.warn("Remote play: could not answer a new route", error));
    }

    /**
     * While the host's picture comes straight from the host, the call stops sending its own copy here, which saves the
     * host sending it at all when nobody else watches; the same for its sound, when that comes straight too. Each
     * resumes the moment its direct copy stops.
     */
    private updateQuiet(): void {
        const playing = this.playing;
        const identity = playing?.direct?.picture ? this.deps.routes.identityOf(playing.host) : undefined;
        const sound = !!playing?.direct?.sound;
        const transport = this.transport;
        const previous = this.quiet;
        if (previous?.transport === transport && previous.identity === identity && previous.sound === sound) return;
        this.quiet = identity && transport ? { transport, identity, sound } : null;
        const next = this.quiet;
        if (previous && (previous.transport !== next?.transport || previous.identity !== next.identity)) {
            previous.transport.setShareQuiet?.(previous.identity, false);
        }
        if (next) next.transport.setShareQuiet?.(next.identity, true, next.sound);
    }

    /** The host's game straight from the host while playing, once its picture arrives. */
    public get directPicture(): MediaStream | null {
        return this.playing?.direct?.picture ?? null;
    }

    /** The host's game sound straight from the host, while the picture comes that way too. */
    public get directSound(): MediaStream | null {
        return this.playing?.direct?.picture ? this.playing.direct.sound : null;
    }

    /** The direct connection's figures while playing on it. */
    public get directStats(): StreamStats | null {
        return this.playing?.direct?.picture ? this.playing.direct.stats : null;
    }

    /** Sends a sealed packet straight to the host when connected that way, otherwise through the call. */
    private hand(
        playing: Playing,
        identity: string,
        transport: RemotePlayTransport,
        packet: Uint8Array,
    ): Promise<boolean> {
        if (playing.direct?.send(packet)) return Promise.resolve(true);
        return transport.sendInput(identity, packet);
    }

    /** While playing, the host's stream is shown as soon as each frame arrives. */
    private setLowLatency(enabled: boolean): void {
        const previous = this.lowLatency;
        this.lowLatency = null;
        previous?.transport.setLowLatency?.(previous.identity, false);
        if (!enabled) return;
        const identity = this.playing && this.deps.routes.identityOf(this.playing.host);
        if (!identity || !this.transport) return;
        this.lowLatency = { transport: this.transport, identity };
        this.transport.setLowLatency?.(identity, true);
    }

    private takeCursor(playing: Playing, update: CursorUpdate): void {
        const desk = playing.desk;
        if (!desk) return;
        if (update.shape && desk.cursorShapes.size < 128) desk.cursorShapes.set(update.shape.hash, update.shape);
        if (update.revision < desk.cursorRevision) return;
        const shape = update.shape ?? (update.hash ? desk.cursorShapes.get(update.hash) : undefined);
        desk.cursorRevision = update.revision;
        if (desk.cursor?.status === update.status && desk.cursor.shape?.hash === shape?.hash) return;
        desk.cursor = { status: update.status, shape };
        this.publishPlaying();
    }

    private publishPlaying(): void {
        const playing = this.playing;
        if (!playing) return;
        this.setPhase({
            kind: "playing",
            host: playing.host,
            seat: playing.seat,
            grantId: playing.grantId,
            // Until the controller has been at rest here, the host is not getting its input either.
            status:
                playing.permissions.controller && playing.status !== "paused" && !playing.armed
                    ? "waiting"
                    : playing.status,
            roundTripMs: playing.roundTripMs,
            controllerConnected: playing.controllerConnected,
            stalled: this.now() - playing.lastAckAt > STALL_MS,
            reconnecting: playing.offline,
            control: playing.desk !== null,
            captured: playing.desk?.captured ?? false,
            ...(playing.granular && {
                permissions: playing.permissions,
                clipboardEnabled: playing.clipboardEnabled,
            }),
            ...(playing.desk?.cursor && { cursor: playing.desk.cursor }),
        });
    }

    /** Controllers were connected or disconnected: look at once rather than at the next poll. */
    public checkControllers(): void {
        this.poll();
    }

    private readonly poll = (): void => {
        const playing = this.playing;
        if (!playing) return;
        if (!this.deps.routes.identityOf(playing.host)) {
            this.end(playing.host, "host_left");
            return;
        }
        const patience = playing.droppedSinceAck ? LOST_SEAT_MS : ACK_TIMEOUT_MS;
        if (this.now() - playing.lastAckAt > patience) {
            // The host may still hear control messages: give the seat back rather than leave it held.
            this.end(playing.host, "unreachable");
            this.handBack(playing.host, playing.session, playing.grantId);
            return;
        }
        if (playing.desk) this.pollDesk(playing, playing.desk);
        if (!playing.permissions.controller) {
            if (!playing.offline && playing.inFlight === 0 && this.now() - playing.lastSentAt >= HEARTBEAT_MS) {
                void this.sendHeartbeat(playing);
            }
            const stalled = this.now() - playing.lastAckAt > STALL_MS;
            if (stalled !== (this._phase.kind === "playing" && this._phase.stalled)) this.publishPlaying();
            return;
        }
        if (this.focus === "moving") {
            // Hold what the transport took last: keep it alive for the host without reading anything new.
            if (playing.inFlight > 0 || playing.offline) return;
            if (playing.repeats > 0 || this.now() - playing.lastSentAt >= HEARTBEAT_MS) {
                if (playing.repeats > 0) playing.repeats--;
                void this.sendState(playing, playing.lastHanded);
            }
            return;
        }
        const focused = this.focus === "focused";
        const pad = this.deps.gamepads()[playing.padIndex] ?? null;
        const read = pad ? padStateFromGamepad(pad, playing.touchpad) : null;
        const connected = read !== null;
        if (!connected && playing.controllerConnected) this.release(playing);
        const stalled = this.now() - playing.lastAckAt > STALL_MS;
        let changed = connected !== playing.controllerConnected;
        playing.controllerConnected = connected;
        if (read && focused && !playing.armed && isPadResting(read)) {
            playing.armed = true;
            changed = true;
        }
        if (changed || stalled !== (this._phase.kind === "playing" && this._phase.stalled)) this.publishPlaying();
        const state = read && focused && playing.armed ? read : NEUTRAL_PAD;
        // One packet in flight at a time: the next poll carries anything newer. Nothing can go out while reconnecting.
        if (playing.inFlight > 0 || playing.offline) return;
        if (!samePadState(state, playing.lastSent)) playing.repeats = REPEATS + 1;
        if (playing.repeats > 0 || this.now() - playing.lastSentAt >= HEARTBEAT_MS) {
            if (playing.repeats > 0) playing.repeats--;
            void this.sendState(playing, state);
        }
    };

    private async sendHeartbeat(playing: Playing): Promise<void> {
        const identity = this.deps.routes.identityOf(playing.host);
        const transport = this.transport;
        if (!identity || !transport) return;
        const generation = this.mediaGeneration;
        playing.lastSentAt = this.now();
        playing.inFlight++;
        try {
            const packet = await playing.channel.sealHeartbeat(Math.floor(this.now()) >>> 0);
            if (playing === this.playing && generation === this.mediaGeneration) {
                await this.hand(playing, identity, transport, packet);
            }
        } catch (error) {
            logger.warn("Remote play: could not send seat keepalive", error);
        } finally {
            playing.inFlight--;
        }
    }

    /**
     * Seals and sends a state. Waits its turn behind a packet in flight unless `urgent`. A state other than rest is
     * dropped if the controller stopped being usable, or this device's media dropped or moved, while it was sealed:
     * the next poll sends whatever is held then.
     */
    private async sendState(playing: Playing, state: PadState, urgent = false): Promise<void> {
        if (!playing.permissions.controller || (playing.inFlight > 0 && !urgent)) return;
        const identity = this.deps.routes.identityOf(playing.host);
        const transport = this.transport;
        if (!identity || !transport) return;
        const epoch = playing.epoch;
        const revision = playing.revision;
        const generation = this.mediaGeneration;
        playing.inFlight++;
        playing.lastSent = state;
        playing.lastSentAt = this.now();
        let sealing = true;
        try {
            const packet = await playing.channel.sealPad({
                sentAt: Math.floor(this.now()) >>> 0,
                state,
                revision: playing.granular ? revision : undefined,
            });
            // Sealed: the next state may be sealed now, whatever the network does with this one.
            sealing = false;
            playing.inFlight--;
            if (playing.revision !== revision) return;
            const moved = generation !== this.mediaGeneration;
            // Letting go of controls is never held back: a focus move that voids presses still passes a release, or
            // the fuller state before it would be held instead.
            const lettingGo = moved ? samePadState(state, NEUTRAL_PAD) : onlyLetsGo(state, playing.lastHanded);
            if ((moved || epoch !== playing.epoch) && !lettingGo) {
                // After a media change, whatever is held now goes on the next polls instead.
                if (moved) playing.repeats = REPEATS + 1;
                return;
            }
            const order = ++playing.handOrder;
            const handed = await this.hand(playing, identity, transport, packet);
            // What a focus move holds: a press the transport refused is not repeated, unless newer states came since.
            if (order === playing.handOrder && (handed || onlyLetsGo(state, playing.lastHanded))) {
                playing.lastHanded = state;
            }
        } catch (error) {
            logger.warn("Remote play: could not send controller input", error);
        } finally {
            if (sealing) playing.inFlight--;
        }
    }

    /**
     * Sends the keyboard and mouse state when it changed and could not go at once, repeats a change in case a packet
     * is lost, and keeps it alive for the host while captured.
     */
    private pollDesk(playing: Playing, desk: DeskStream): void {
        if (desk.inFlight > 0 || playing.offline) return;
        if (!sameDeskState(desk.current, desk.lastSent)) desk.repeats = REPEATS + 1;
        const live = desk.captured && this.focus === "focused";
        if (desk.repeats > 0 || (live && this.now() - desk.lastSentAt >= HEARTBEAT_MS)) {
            if (desk.repeats > 0) desk.repeats--;
            void this.sendDesk(playing, desk, desk.current);
        }
    }

    /** Seals and sends a keyboard and mouse state, as {@link sendState} does a controller's. */
    private async sendDesk(playing: Playing | null, desk: DeskStream, state: DeskState, urgent = false): Promise<void> {
        if (!playing || playing.desk !== desk || (desk.inFlight > 0 && !urgent)) return;
        const identity = this.deps.routes.identityOf(playing.host);
        const transport = this.transport;
        if (!identity || !transport) return;
        const epoch = desk.epoch;
        const revision = playing.revision;
        const generation = this.mediaGeneration;
        desk.inFlight++;
        desk.lastSent = state;
        desk.lastSentAt = this.now();
        let sealing = true;
        try {
            const packet = await playing.channel.sealDesk({
                sentAt: Math.floor(this.now()) >>> 0,
                state,
                revision: playing.granular ? revision : undefined,
            });
            sealing = false;
            desk.inFlight--;
            if (playing.revision !== revision) return;
            const moved = generation !== this.mediaGeneration;
            // As for a controller, letting go is never held back; anything else sealed across a change is dropped.
            const lettingGo = moved
                ? state.buttons === 0 && state.keys.every((byte) => byte === 0)
                : deskOnlyLetsGo(state, desk.lastHanded);
            if ((moved || epoch !== desk.epoch) && !lettingGo) {
                if (moved) desk.repeats = REPEATS + 1;
                return;
            }
            const order = ++desk.handOrder;
            const handed = await this.hand(playing, identity, transport, packet);
            if (order === desk.handOrder && (handed || deskOnlyLetsGo(state, desk.lastHanded))) {
                desk.lastHanded = state;
            }
        } catch (error) {
            logger.warn("Remote play: could not send keyboard and mouse input", error);
        } finally {
            if (sealing) desk.inFlight--;
        }
    }

    /** Tells a host this device gave up its seat. */
    private handBack(host: Device, session: string, grantId: string): void {
        void this.deps.control
            .send(host, { op: "leave", session, grant_id: grantId })
            .catch((error) => logger.warn("Remote play: could not give a seat back", error));
    }

    private stopPlaying(): void {
        // However the game ends, a press still being sealed must not reach it, and the controller goes to rest. No more
        // polls will repeat that, so every copy goes now.
        if (this.playing) this.release(this.playing, REPEATS + 1, false);
        if (this.playing?.desk) this.releaseDesk(this.playing.desk, REPEATS + 1, false);
        if (this.playing?.clipboardEnabled) this.deps.clipboard?.access(this.playing.grantId, false);
        this.earlyPermissions.clear();
        this.setLowLatency(false);
        clearInterval(this.pollTimer);
        this.pollTimer = undefined;
        // Resting states still being sealed go through the call once the direct connection is closed.
        this.playing?.direct?.close();
        this.earlyStream = null;
        this.playing = null;
        this.updateQuiet();
    }

    private end(host: Device, reason: GuestEndReason): void {
        clearTimeout(this.requestTimer);
        this.stopPlaying();
        this.setPhase({ kind: "ended", host, reason });
    }

    /**
     * While enabled, calls `onPress` with a controller's index when a button is pressed on it: the gesture that asks
     * to play. Only a new press counts, not a button already held when watching starts, though another button pressed
     * while that one is held does. Nothing counts while the app has no focus, say while the person plays something
     * else with the controller, nor a button still held when focus comes back.
     */
    public watchForJoin(enabled: boolean, onPress?: (padIndex: number) => void): void {
        clearInterval(this.joinTimer);
        this.joinTimer = undefined;
        if (!enabled || !onPress) return;
        this.joinPressed = this.pressedByPad();
        this.joinTimer = setInterval(() => {
            const previous = this.joinPressed;
            this.joinPressed = this.pressedByPad();
            if (this.focus !== "focused") return;
            for (const [index, pressed] of this.joinPressed) {
                // A controller that appeared since watching started has nothing held from before.
                if (pressed & ~(previous.get(index) ?? 0)) {
                    onPress(index);
                    return;
                }
            }
        }, JOIN_WATCH_MS);
    }

    private pressedByPad(): Map<number, number> {
        const pressed = new Map<number, number>();
        this.deps.gamepads().forEach((pad, index) => {
            const state = pad && padStateFromGamepad(pad);
            if (state) pressed.set(index, pressedControls(state));
        });
        return pressed;
    }

    /** Whether any controller this app can use is connected. */
    public get hasController(): boolean {
        return this.deps.gamepads().some((pad) => pad !== null && padStateFromGamepad(pad) !== null);
    }

    public dispose(): void {
        if (this.disposed) return;
        if (this.playing) this.leave();
        if (this._phase.kind === "requesting") this.cancel();
        this.disposed = true;
        clearTimeout(this.requestTimer);
        clearTimeout(this.expiryTimer);
        this.watchForJoin(false);
        this.stopPlaying();
        this.setTransport(null);
        this.deps.control.off(ControlEvent.Message, this.onControl);
        this.removeAllListeners();
    }
}
