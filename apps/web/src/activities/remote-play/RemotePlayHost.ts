import type { RemotePlayCursor } from "shared-types";
import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import type { RemotePlayClipboardValue, RemotePlayPadType, RemotePlayPermissions } from "shared-types";

import type { RumbleState } from "./RemotePlayChannel";
import { ControlEvent, type ControlLink } from "./RemotePlayControl";
import {
    defaultPermissions,
    encodeOffer,
    fitsClipboard,
    OFFER_INTERVAL_MS,
    randomId,
    type ControlMessage,
    type CursorUpdate,
    type EndReason,
} from "./RemotePlayProtocol";
import { RemotePlaySeats, sameDevice, SeatsEvent, type Device, type PadSink, type SeatInfo } from "./RemotePlaySeats";
import { HostStream, StreamEvent, type StreamOptions, type StreamSettings } from "./RemotePlayStream";
import { NO_STATS, type StreamStats } from "./RemotePlayStreamStats";
import type { RemotePlayTransport, Routes, TransportEventKind } from "./RemotePlayTransport";

/** How far the host can trust that a device is who it says. */
export type DeviceTrust =
    /** The host verified this person, and they signed this device. */
    | "verified"
    /** The person signed this device themselves; the host has not verified the person. */
    | "signed"
    /** Nobody vouches for this device: for example, one added to the account without the person's other devices. */
    | "unverified";

/** Someone asking the host to play. */
export interface PendingRequest {
    readonly requestId: string;
    /** Requested controller type, when given. */
    readonly padType?: RemotePlayPadType;
    readonly from: Device;
    readonly trust: DeviceTrust;
    /** Whether they ask to use the keyboard and mouse too. */
    readonly control: boolean;
    readonly granular?: boolean;
    /** When it arrived, by this device's clock. */
    readonly at: number;
}

/** An unanswered request is dropped after this long, and the guest told no. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** At most this many requests wait for an answer; more are refused at once. */
const MAX_PENDING = 8;
/** How many cancelled requests are remembered. */
const MAX_CANCELLED = 64;
const WATCHDOG_MS = 50;
/** How often a direct connection that lost its route is offered a new one, until it has one again or closes. */
export const RESTART_MS = 2000;
/** How long after a working direct connection closed a new one is first offered; doubled each time, up to a cap. */
export const REOPEN_MS = 1000;
const MAX_REOPEN_MS = 30_000;
/** How often direct connections are checked against the share, which can change to another window or gain sound. */
export const FOLLOW_MS = 1000;

export enum HostEvent {
    Changed = "changed",
    /** A new request arrived: the interface should draw the host's attention. */
    Requested = "requested",
}

type Events = {
    [HostEvent.Changed]: () => void;
    [HostEvent.Requested]: (request: PendingRequest) => void;
};

export interface HostDeps {
    control: ControlLink;
    routes: Routes;
    sink: PadSink;
    trustOf: (device: Device) => Promise<DeviceTrust>;
    /** Whether this computer can give a guest its keyboard and mouse. */
    allowsControl?: boolean;
    /** Direct connections to players for the game; without it, games go through the call only. */
    stream?: HostStreamDeps;
    now?: () => number;
    clipboard?: {
        watch: (grantId: string, enabled: boolean) => void;
        write: (grantId: string, text: string) => Promise<boolean>;
        notice: (notice: "received" | "too_large") => void;
    };
}

/** What the host needs to stream its game straight to a player. */
export interface HostStreamDeps {
    /** The shared screen's tracks right now. */
    tracks: () => readonly MediaStreamTrack[];
    options: () => StreamOptions;
    /** How the host sends the game now. */
    settings?: () => StreamSettings;
}

/** A player's direct connection; null while it is being made. */
interface CursorDelivery {
    readonly seat: SeatInfo;
    readonly olmShapes: Set<string>;
    readonly directShapes: Set<string>;
    direct: HostStream | null;
    update: CursorUpdate;
    lastSent: number;
    inFlight: boolean;
}

interface DirectEntry {
    readonly holder: Device;
    stream: HostStream | null;
    /** Offers the connection new routes while it has lost its own. */
    restartTimer?: ReturnType<typeof setInterval>;
}

/**
 * Whether a device may be given control of the keyboard and mouse. A device nobody vouches for may be someone who
 * only has the person's password: they may play with a controller at most.
 */
export function mayControl(trust: DeviceTrust): boolean {
    return trust !== "unverified";
}

/**
 * The host's side of one game share: announces seats, collects requests for the host to answer, gives approved
 * devices a seat with its own secret, and drives virtual controllers from their sealed packets. Nothing is ever
 * granted without the host's answer.
 */
export class RemotePlayHost extends TypedEventEmitter<HostEvent, Events> {
    /** Changes with every game share, so old grants and requests cannot carry over. */
    public readonly sessionId = randomId();
    public readonly seats: RemotePlaySeats;
    private readonly pending = new Map<string, PendingRequest>();
    /** Requests whose device is being checked before the host sees them. A request cancelled meanwhile leaves. */
    private readonly checking = new Map<string, Device>();
    /** Recently granted requests and their grants: a cancel can cross its grant on the way. */
    private readonly granted = new Map<string, { readonly grantId: string; readonly to: Device }>();
    /** Recently cancelled requests: a cancel can overtake its request on the way. */
    private readonly cancelled = new Set<string>();
    /** Players' direct connections, by grant id. */
    private readonly direct = new Map<string, DirectEntry>();
    /** Seats whose direct connection closed after working, and is made again: when, and how long the next wait is. */
    private readonly reopening = new Map<string, { timer?: ReturnType<typeof setTimeout>; delay: number }>();
    private readonly trusted = new Set<string>();
    private readonly clipboardGrants = new Set<string>();
    private clipboardSequence = 0;
    private readonly receivedClipboard = new Map<string, number>();
    private readonly retryPermissions = new Set<string>();
    private cursor?: CursorDelivery;
    private cursorRevision = 0;
    private transport: RemotePlayTransport | null = null;
    /** Changes with every new or lost connection to the media room, and whenever someone leaves it. */
    private transportGeneration = 0;
    private unsubscribe?: () => void;
    private offerTimer?: ReturnType<typeof setInterval>;
    private watchdog?: ReturnType<typeof setInterval>;
    private followTimer?: ReturnType<typeof setInterval>;
    private following = false;
    private open = true;
    private stopped = false;
    private readonly now: () => number;

    public constructor(private readonly deps: HostDeps) {
        super();
        this.now = deps.now ?? ((): number => performance.now());
        this.seats = new RemotePlaySeats(deps.sink, this.now);
        this.seats.on(SeatsEvent.Changed, this.changed);
        this.seats.on(SeatsEvent.Lost, (seat) => void this.tell(seat, "lost"));
        deps.control.on(ControlEvent.Message, this.onControl);
        this.watchdog = setInterval(this.tick, WATCHDOG_MS);
        this.offerTimer = setInterval(() => {
            for (const seat of this.seats.list) {
                if (this.retryPermissions.has(seat.grantId)) this.sendPermissions(seat);
            }
            void this.announce();
        }, OFFER_INTERVAL_MS);
        if (deps.stream) this.followTimer = setInterval(() => void this.followShare(), FOLLOW_MS);
    }

    /**
     * Sends players the share as it is now: another window, or its sound turned on or off, goes over their direct
     * connections as it does through the call. A connection that cannot take the change is made again.
     */
    private async followShare(): Promise<void> {
        const deps = this.deps.stream;
        if (!deps || this.following || this.stopped) return;
        this.following = true;
        try {
            const tracks = deps.tracks();
            for (const entry of this.direct.values()) {
                const stream = entry.stream;
                if (!stream || stream.isClosed) continue;
                if (!(await stream.useTracks(tracks))) stream.close();
            }
        } finally {
            this.following = false;
        }
    }

    private readonly changed = (): void => {
        this.closeEndedStreams();
        const seats = this.seats.list;
        for (const id of this.trusted) if (!seats.some((seat) => seat.grantId === id)) this.trusted.delete(id);
        for (const id of this.retryPermissions)
            if (!seats.some((seat) => seat.grantId === id)) this.retryPermissions.delete(id);
        for (const id of this.receivedClipboard.keys()) {
            if (!seats.some((seat) => seat.grantId === id)) this.receivedClipboard.delete(id);
        }
        if (this.deps.clipboard) {
            for (const id of this.clipboardGrants) {
                if (seats.some((seat) => seat.grantId === id && seat.permissions.clipboard)) continue;
                this.clipboardGrants.delete(id);
                this.deps.clipboard.watch(id, false);
            }
            for (const seat of seats) {
                if (!seat.permissions.clipboard || this.clipboardGrants.has(seat.grantId)) continue;
                this.clipboardGrants.add(seat.grantId);
                this.deps.clipboard.watch(seat.grantId, true);
            }
        }
        this.emit(HostEvent.Changed);
    };

    /** Whether a player's game goes straight to them now, rather than through the call. */
    public isDirect(grantId: string): boolean {
        return !!this.direct.get(grantId)?.stream?.ready;
    }

    /**
     * Sends the game to every player as the host now set it. A change the connections cannot take on the way, such
     * as another codec, makes them again: the call carries the game for that moment.
     */
    public async applySettings(): Promise<void> {
        const settings = this.deps.stream?.settings?.();
        if (!settings) return;
        await Promise.all(
            [...this.direct.values()].map(async ({ stream }) => {
                if (stream && !stream.isClosed && !(await stream.applySettings(settings))) stream.close();
            }),
        );
    }

    /** How the game goes straight to a player, while it does; null while it goes through the call. */
    public directStats(grantId: string): StreamStats | null {
        const stream = this.direct.get(grantId)?.stream;
        return stream?.ready ? (stream.stats ?? NO_STATS) : null;
    }

    /** Offers a player a direct connection for the game. Players that cannot make one keep the call's share. */
    private async openStream(seat: SeatInfo): Promise<void> {
        const deps = this.deps.stream;
        if (!deps || this.stopped || this.direct.has(seat.grantId)) return;
        const tracks = deps.tracks();
        if (!tracks.some((track) => track.kind === "video")) return;
        const entry: DirectEntry = { holder: seat.holder, stream: null };
        this.direct.set(seat.grantId, entry);
        let made: Awaited<ReturnType<typeof HostStream.offer>>;
        try {
            made = await HostStream.offer(tracks, { ...deps.options(), settings: deps.settings?.() });
        } catch (error) {
            logger.warn("Remote play: could not make a direct connection", error);
            if (this.direct.get(seat.grantId) === entry) this.direct.delete(seat.grantId);
            return;
        }
        // The seat may have ended, or hosting stopped, meanwhile.
        if (this.direct.get(seat.grantId) !== entry || this.stopped) {
            made.stream.close();
            return;
        }
        const stream = made.stream;
        entry.stream = stream;
        stream.on(StreamEvent.Packet, (packet) => this.takeDirect(packet, seat.grantId, seat.holder, stream));
        stream.on(StreamEvent.Changed, () => {
            this.watchRoute(seat.grantId, entry, stream);
            this.changed();
        });
        stream.on(StreamEvent.Closed, () => {
            clearInterval(entry.restartTimer);
            if (this.direct.get(seat.grantId) === entry) {
                this.direct.delete(seat.grantId);
                // Made again if it worked, and kept being made while that fails, less and less often.
                if (stream.wasConnected || this.reopening.has(seat.grantId)) this.reopen(seat.grantId);
            }
            this.emit(HostEvent.Changed);
        });
        try {
            await this.deps.control.send(seat.holder, {
                op: "stream",
                session: this.sessionId,
                grant_id: seat.grantId,
                sdp_type: "offer",
                sdp: made.sdp,
            });
        } catch (error) {
            logger.warn("Remote play: could not offer a direct connection", error);
            stream.close();
        }
    }

    /**
     * While a direct connection has lost its route, say as the player's network changed, the game goes through the
     * call and the host keeps offering the player a new route. The connection carries on once one works.
     */
    private watchRoute(grantId: string, entry: DirectEntry, stream: HostStream): void {
        if (stream.lost) {
            if (entry.restartTimer !== undefined) return;
            const restart = async (): Promise<void> => {
                let sdp: string | null;
                try {
                    sdp = await stream.restart();
                } catch (error) {
                    logger.warn("Remote play: could not restart a direct connection", error);
                    return;
                }
                if (!sdp || this.direct.get(grantId) !== entry || this.stopped || !stream.lost) return;
                await this.deps.control
                    .send(entry.holder, {
                        op: "stream",
                        session: this.sessionId,
                        grant_id: grantId,
                        sdp_type: "offer",
                        sdp,
                        restart: true,
                    })
                    .catch((error) => logger.warn("Remote play: could not offer a new route", error));
            };
            entry.restartTimer = setInterval(() => void restart(), RESTART_MS);
            void restart();
        } else if (entry.restartTimer !== undefined) {
            clearInterval(entry.restartTimer);
            entry.restartTimer = undefined;
        }
        if (stream.ready) this.reopening.delete(grantId);
    }

    /** Makes a seat's direct connection again, after the one that worked closed: soon, then less and less often. */
    private reopen(grantId: string): void {
        if (this.stopped) return;
        const state = this.reopening.get(grantId) ?? { delay: REOPEN_MS };
        clearTimeout(state.timer);
        state.timer = setTimeout(() => {
            state.timer = undefined;
            const seat = this.seats.list.find((s) => s.grantId === grantId);
            if (!seat || this.stopped) return void this.reopening.delete(grantId);
            void this.openStream(seat);
        }, state.delay);
        state.delay = Math.min(MAX_REOPEN_MS, state.delay * 2);
        this.reopening.set(grantId, state);
    }

    /** Input that came straight from a player, taken as if it came through the call. */
    private takeDirect(packet: Uint8Array, grantId: string, from: Device, stream: HostStream): void {
        const stillValid = (): boolean =>
            !this.stopped &&
            !stream.isClosed &&
            this.seats.list.some((seat) => seat.grantId === grantId && sameDevice(seat.holder, from)) &&
            this.deps.control.isMember(from);
        if (!stillValid()) return;
        void this.seats.take(packet, from, stillValid).then((ack) => {
            if (!ack || !stillValid() || stream.send(ack)) return;
            const identity = this.deps.routes.identityOf(from);
            if (identity) void this.transport?.sendInput(identity, ack);
        });
    }

    /** Closes the direct connections of seats that ended. */
    private closeEndedStreams(): void {
        const live = (grantId: string): boolean => this.seats.list.some((seat) => seat.grantId === grantId);
        for (const [grantId, entry] of this.direct) {
            if (live(grantId)) continue;
            this.direct.delete(grantId);
            clearInterval(entry.restartTimer);
            entry.stream?.close();
        }
        for (const [grantId, state] of this.reopening) {
            if (live(grantId)) continue;
            clearTimeout(state.timer);
            this.reopening.delete(grantId);
        }
    }

    /** Requests waiting for the host, oldest first. */
    public get requests(): PendingRequest[] {
        return [...this.pending.values()];
    }

    /** Whether new requests are taken. Existing players keep playing either way. */
    public get isOpen(): boolean {
        return this.open;
    }

    public setOpen(open: boolean): void {
        if (this.open === open || this.stopped) return;
        this.open = open;
        if (!open) {
            for (const request of this.requests) void this.decline(request.requestId, "closed");
            for (const [requestId, device] of this.checking) void this.refuse(requestId, device, "closed");
            this.checking.clear();
        }
        void this.announce();
        this.changed();
    }

    public setCapacity(seats: number): void {
        for (const ended of this.seats.setCapacity(seats)) void this.tell(ended, "removed");
        void this.announce();
    }

    /** Connects to the call's media room, or disconnects from it with null. */
    public setTransport(transport: RemotePlayTransport | null): void {
        if (transport === this.transport) return;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
        this.transport = transport;
        this.transportGeneration++;
        if (transport) {
            this.unsubscribe = transport.subscribe(this.onTransport);
            void this.announce();
        }
    }

    private readonly onTransport = (kind: TransportEventKind, payload: Uint8Array | null, identity: string): void => {
        if (kind === "joined") {
            void this.announce([identity]);
            return;
        }
        if (kind === "left" || kind === "reset") {
            // Packets from the departed participant, or from a media room since replaced, still being decrypted are
            // not applied.
            this.transportGeneration++;
            return;
        }
        if (kind === "offline") {
            // This device's media dropped: no input can arrive, so the controllers rest now rather than at the
            // watchdog, and packets still being decrypted are not applied. Seats stay for the guests to resume.
            this.transportGeneration++;
            this.seats.restAll();
            return;
        }
        if (kind === "online") {
            void this.announce();
            return;
        }
        if (kind !== "input" || !payload) return;
        const transport = this.transport;
        // Input is taken only while this device's media is connected, whatever is still in the room's queues.
        if (!transport?.connected) return;
        const from = this.deps.routes.deviceOf(identity);
        if (!from) return;
        const generation = this.transportGeneration;
        // Checked again after decryption: the connection, the call's memberships or this share may have changed.
        const stillValid = (): boolean => {
            if (this.stopped || this.transportGeneration !== generation || !transport.connected) return false;
            const now = this.deps.routes.deviceOf(identity);
            return !!now && sameDevice(now, from) && this.deps.control.isMember(from);
        };
        void this.seats.take(payload, from, stillValid).then((ack) => {
            if (ack && stillValid()) void this.transport?.sendInput(identity, ack);
        });
    };

    /** Whether someone could be given the keyboard and mouse now: this computer can, and nobody has them. */
    public get controlOffered(): boolean {
        return !!this.deps.allowsControl && this.open && !this.seats.controlHolder;
    }

    /** Tells everyone, or just the given participants, which seats there are. */
    private async announce(identities?: string[]): Promise<void> {
        const transport = this.transport;
        if (!transport || this.stopped) return;
        const players = this.seats.list.map((seat) => ({
            seat: seat.seat,
            user_id: seat.holder.userId,
            device_id: seat.holder.deviceId,
        }));
        const payload = encodeOffer({
            session: this.sessionId,
            open: this.open,
            seats: this.seats.capacity,
            players,
            control: this.controlOffered,
        });
        if (!(await transport.sendOffer(payload, identities))) logger.debug("Remote play: announcement not sent");
    }

    private readonly onControl = (message: ControlMessage, from: Device): void => {
        if (this.stopped || message.session !== this.sessionId) return;
        switch (message.op) {
            case "request":
                void this.takeRequest(message.request_id, from, message.control, message.pad_type, message.granular);
                return;
            case "cancel": {
                this.cancelled.add(message.request_id);
                if (this.cancelled.size > MAX_CANCELLED) {
                    this.cancelled.delete(this.cancelled.values().next().value!);
                }
                // The guest gave up before the grant reached it: it will not play, so its seat is free again.
                const granted = this.granted.get(message.request_id);
                if (granted && sameDevice(granted.to, from)) {
                    this.granted.delete(message.request_id);
                    if (this.seats.end(granted.grantId)) void this.announce();
                }
                const checking = this.checking.get(message.request_id);
                if (checking && sameDevice(checking, from)) this.checking.delete(message.request_id);
                const request = this.pending.get(message.request_id);
                if (request && sameDevice(request.from, from)) {
                    this.pending.delete(message.request_id);
                    this.changed();
                }
                return;
            }
            case "leave": {
                const seat = this.seats.list.find((s) => s.grantId === message.grant_id);
                if (seat && sameDevice(seat.holder, from)) {
                    this.seats.end(seat.grantId);
                    void this.announce();
                }
                return;
            }
            case "clipboard": {
                const seat = this.seats.holderOf(from);
                const clipboard = this.deps.clipboard;
                if (
                    !clipboard ||
                    !seat?.permissions.clipboard ||
                    seat.grantId !== message.grant_id ||
                    seat.revision !== message.revision ||
                    !this.deps.control.isMember(from) ||
                    message.sequence <= (this.receivedClipboard.get(seat.grantId) ?? 0)
                )
                    return;
                this.receivedClipboard.set(seat.grantId, message.sequence);
                void clipboard
                    .write(seat.grantId, message.text)
                    .then((written) => {
                        if (written && this.seats.holderOf(from)?.grantId === seat.grantId)
                            clipboard.notice("received");
                    })
                    .catch(() => logger.debug("Remote play: could not write clipboard"));
                return;
            }
            case "stream": {
                const entry = this.direct.get(message.grant_id);
                if (message.sdp_type !== "answer" || !entry?.stream || !sameDevice(entry.holder, from)) return;
                entry.stream.accept(message.sdp).catch((error) => {
                    logger.warn("Remote play: a player's direct connection answer was refused", error);
                    entry.stream?.close();
                });
                return;
            }
        }
    };

    /** Why a request cannot be taken now, if it cannot. */
    private refusalFor(from: Device): "closed" | "full" | null {
        if (!this.open) return "closed";
        if (this.seats.full && !this.seats.holderOf(from)) return "full";
        return null;
    }

    private async takeRequest(
        requestId: string,
        from: Device,
        control: boolean,
        padType?: RemotePlayPadType,
        granular?: boolean,
    ): Promise<void> {
        if (this.cancelled.has(requestId)) return;
        // A device asks again (it may have missed the answer): its newest request replaces the old one.
        let replaced = false;
        for (const [id, request] of this.pending) {
            if (sameDevice(request.from, from)) replaced = this.pending.delete(id);
        }
        for (const [id, device] of this.checking) if (sameDevice(device, from)) this.checking.delete(id);
        if (replaced) this.changed();
        const refusal = this.refusalFor(from);
        if (refusal) return this.refuse(requestId, from, refusal);
        if (this.pending.size + this.checking.size >= MAX_PENDING) return this.refuse(requestId, from, "full");
        this.checking.set(requestId, from);
        let trust: DeviceTrust = "unverified";
        try {
            trust = await this.deps.trustOf(from);
        } catch (error) {
            logger.warn("Remote play: could not check a device", error);
        }
        // Meanwhile the request may have been cancelled or replaced, the host may have stopped taking requests or
        // filled every seat, or the device may have left.
        if (!this.checking.delete(requestId) || this.stopped || !this.deps.control.isMember(from)) return;
        const late = this.refusalFor(from);
        if (late) return this.refuse(requestId, from, late);
        const request: PendingRequest = { requestId, from, trust, control, padType, granular, at: this.now() };
        this.pending.set(requestId, request);
        this.changed();
        this.emit(HostEvent.Requested, request);
    }

    private async refuse(requestId: string, to: Device, reason: "declined" | "full" | "closed"): Promise<void> {
        try {
            await this.deps.control.send(to, { op: "deny", session: this.sessionId, request_id: requestId, reason });
        } catch (error) {
            logger.warn("Remote play: could not answer a request", error);
        }
    }

    /**
     * Whether a waiting request could be given control now: it asks for it, its device may have it, this computer
     * can give it, and nobody has it.
     */
    public canGrantControl(requestId: string): boolean {
        const request = this.pending.get(requestId);
        return (
            !!request?.control && mayControl(request.trust) && !!this.deps.allowsControl && !this.seats.controlHolder
        );
    }

    /**
     * The host lets a request's device play, and with `control` use the keyboard and mouse as well, where
     * {@link canGrantControl} allows. Resolves to its seat, or null if it could not be seated.
     */
    public async allow(
        requestId: string,
        control = false,
        stillConfirmed = (): boolean => true,
    ): Promise<SeatInfo | null> {
        const withControl = control && this.canGrantControl(requestId);
        const request = this.pending.get(requestId);
        if (!request || this.stopped) return null;
        this.pending.delete(requestId);
        this.changed();
        if (!this.deps.control.isMember(request.from)) return null;
        const grant = await this.seats.grant(
            request.from,
            () => withControl && stillConfirmed(),
            request.padType,
            request.granular,
        );
        if (!grant) {
            void this.refuse(requestId, request.from, "full");
            return null;
        }
        // The guest may have cancelled, or hosting stopped, while the seat's keys were made.
        if (this.cancelled.has(requestId) || this.stopped) {
            this.seats.end(grant.grantId);
            return null;
        }
        if (mayControl(request.trust)) this.trusted.add(grant.grantId);
        // Recorded before sending, so a cancel that arrives while the grant is on its way frees the seat at once.
        this.granted.set(requestId, { grantId: grant.grantId, to: request.from });
        if (this.granted.size > MAX_CANCELLED) this.granted.delete(this.granted.keys().next().value!);
        try {
            await this.deps.control.send(request.from, {
                op: "grant",
                session: this.sessionId,
                request_id: requestId,
                grant_id: grant.grantId,
                secret: grant.secret,
                seat: grant.seat,
                pad_type: request.padType === "dualshock4" ? request.padType : undefined,
                control: grant.control,
                ...(request.granular && { permissions: defaultPermissions(grant.control) }),
            });
        } catch (error) {
            logger.warn("Remote play: could not send a grant", error);
            this.granted.delete(requestId);
            if (this.seats.end(grant.grantId)) void this.announce();
            return null;
        }
        // A cancel or leave may have ended the seat while the grant was being sent.
        const seat = this.seats.list.find((s) => s.grantId === grant.grantId) ?? null;
        if (seat) {
            void this.announce();
            void this.openStream(seat);
        }
        return seat;
    }

    /** The host says no. */
    public async decline(requestId: string, reason: "declined" | "closed" = "declined"): Promise<void> {
        const request = this.pending.get(requestId);
        if (!request) return;
        this.pending.delete(requestId);
        this.changed();
        await this.refuse(requestId, request.from, reason);
    }

    /** Takes a seat away. The controller is released at once, before the guest is told. */
    public remove(grantId: string, reason: EndReason = "removed"): void {
        const ended = this.seats.end(grantId);
        if (!ended) return;
        void this.tell(ended, reason);
        void this.announce();
    }

    /** Whether this seat can take native desktop input after the host confirms. */
    public canChangeDesktopInput(grantId: string): boolean {
        const holder = this.seats.controlHolder;
        return !!this.deps.allowsControl && this.trusted.has(grantId) && (!holder || holder.grantId === grantId);
    }

    /** Changes a seat's permissions. The caller confirms with the desktop before enabling native input. */
    public changePermissions(grantId: string, changes: Partial<RemotePlayPermissions>): boolean {
        const current = this.seats.list.find((seat) => seat.grantId === grantId);
        if (!current || this.stopped) return false;
        if ((changes.keyboard || changes.mouse) && !this.canChangeDesktopInput(grantId)) return false;
        if (changes.clipboard && (!current.granular || !this.deps.clipboard)) return false;
        const seat = this.seats.setPermissions(grantId, { ...current.permissions, ...changes });
        if (!seat) return false;
        if (seat.granular) this.sendPermissions(seat);
        void this.announce();
        return true;
    }

    private sendPermissions(seat: SeatInfo): void {
        this.retryPermissions.delete(seat.grantId);
        void this.deps.control
            .send(seat.holder, {
                op: "permissions",
                session: this.sessionId,
                grant_id: seat.grantId,
                revision: seat.revision,
                permissions: seat.permissions,
            })
            .catch((error) => {
                const current = this.seats.holderOf(seat.holder);
                if (current?.grantId === seat.grantId && current.revision === seat.revision) {
                    this.retryPermissions.add(seat.grantId);
                }
                logger.warn("Remote play: could not send permission change", error);
            });
    }

    /** Shares a changed host clipboard with the device whose watcher reported it. */
    public shareClipboard(grantId: string, value: RemotePlayClipboardValue): void {
        if (!this.clipboardGrants.has(grantId) || this.stopped || (!value.tooLarge && value.text === "")) return;
        const seat = this.seats.list.find((entry) => entry.grantId === grantId);
        if (!seat?.permissions.clipboard || !this.deps.control.isMember(seat.holder)) return;
        if (value.tooLarge || !fitsClipboard(value.text)) {
            this.deps.clipboard?.notice("too_large");
            return;
        }
        void this.deps.control
            .send(seat.holder, {
                op: "clipboard",
                session: this.sessionId,
                grant_id: grantId,
                revision: seat.revision,
                sequence: ++this.clipboardSequence,
                text: value.text,
            })
            .catch(() => logger.warn("Remote play: could not send clipboard"));
    }

    /** The host took back their keyboard and mouse. The guest keeps the seat. */
    public reclaimControl(): void {
        const holder = this.seats.controlHolder;
        if (holder) this.changePermissions(holder.grantId, { keyboard: false, mouse: false });
    }

    /** Publishes the host cursor to the device currently granted keyboard and mouse control. */
    public updateCursor(cursor: RemotePlayCursor): void {
        const seat = this.seats.controlHolder;
        if (!seat) return;
        const update = { ...cursor, hash: cursor.shape?.hash, revision: ++this.cursorRevision };
        if (this.cursor?.seat.grantId === seat.grantId) {
            this.cursor.update = update;
            this.cursor.lastSent = -Infinity;
        } else {
            this.cursor = {
                seat,
                update,
                olmShapes: new Set(),
                directShapes: new Set(),
                direct: null,
                lastSent: -Infinity,
                inFlight: false,
            };
        }
        this.sendCursor();
    }

    private sendCursor(): void {
        const cursor = this.cursor;
        if (!cursor) return;
        if (this.seats.controlHolder?.grantId !== cursor.seat.grantId) {
            this.cursor = undefined;
            return;
        }
        const direct = this.direct.get(cursor.seat.grantId)?.stream ?? null;
        if (direct !== cursor.direct) {
            cursor.direct = direct;
            cursor.directShapes.clear();
            cursor.lastSent = -Infinity;
        }
        if (this.now() - cursor.lastSent < 1000) return;
        const { update } = cursor;
        const withShape = (shapes: Set<string>): CursorUpdate =>
            update.hash && shapes.has(update.hash) ? { ...update, shape: undefined } : update;
        if (direct?.sendCursor(JSON.stringify(withShape(cursor.directShapes)))) {
            cursor.lastSent = this.now();
            if (update.hash) cursor.directShapes.add(update.hash);
            return;
        }
        if (cursor.inFlight) return;
        cursor.inFlight = true;
        cursor.lastSent = this.now();
        void this.deps.control
            .send(cursor.seat.holder, {
                op: "cursor",
                session: this.sessionId,
                grant_id: cursor.seat.grantId,
                cursor: withShape(cursor.olmShapes),
            })
            .then(
                () => {
                    if (update.hash) cursor.olmShapes.add(update.hash);
                },
                (error: unknown) => logger.debug("Remote play: cursor update could not be sent", error),
            )
            .finally(() => {
                cursor.inFlight = false;
            });
    }

    /** The desktop app let go of the keyboard and mouse by itself: the guest's next state is applied again. */
    public deskRested(): void {
        this.seats.deskRested();
    }

    /** Pauses or resumes every player's input; controllers rest while paused. */
    public setPaused(paused: boolean): void {
        this.seats.setPaused(paused);
    }

    private async tell(seat: SeatInfo, reason: EndReason): Promise<void> {
        try {
            await this.deps.control.send(seat.holder, {
                op: "revoke",
                session: this.sessionId,
                grant_id: seat.grantId,
                reason,
            });
        } catch (error) {
            // The controller is already gone; the guest notices when its acknowledgements stop.
            logger.warn("Remote play: could not tell a guest their seat ended", error);
        }
    }

    /** The desktop app reports its controllers gone (its helper stopped). */
    public controllersLost(): void {
        this.seats.controllersLost();
    }

    /** The desktop app put a seat's controller at rest by itself: the guest's next state is applied again. */
    public controllerRested(seat: number): void {
        this.seats.controllerRested(seat);
    }

    /** A seat's virtual controller could not be made: the seat cannot work. */
    public controllerFailed(seat: number): void {
        const entry = this.seats.list.find((s) => s.seat === seat);
        if (entry) this.remove(entry.grantId);
    }

    /** Updates the motors for the current holder of a controller. */
    public controllerRumble(seat: number, state: RumbleState): void {
        this.seats.setRumble(seat, state);
        this.seats.sendRumble(this.sendRumble);
    }

    private readonly sendRumble = (seat: SeatInfo, packet: Uint8Array): void => {
        if (this.stopped || !this.deps.control.isMember(seat.holder)) return;
        if (this.direct.get(seat.grantId)?.stream?.send(packet)) return;
        const identity = this.deps.routes.identityOf(seat.holder);
        if (identity) void this.transport?.sendInput(identity, packet);
    };

    private readonly tick = (): void => {
        this.seats.tick();
        this.seats.sendRumble(this.sendRumble);
        this.sendCursor();
        const now = this.now();
        let changed = false;
        for (const request of this.requests) {
            const gone = !this.deps.control.isMember(request.from);
            if (gone || now - request.at >= REQUEST_TIMEOUT_MS) {
                this.pending.delete(request.requestId);
                changed = true;
                if (!gone) void this.refuse(request.requestId, request.from, "declined");
            }
        }
        // Someone who left the call loses their seat; there is nobody to tell.
        for (const seat of this.seats.list) {
            if (!this.deps.control.isMember(seat.holder)) {
                this.seats.end(seat.grantId);
                changed = true;
            }
        }
        if (changed) {
            this.changed();
            void this.announce();
        }
    };

    /** Ends hosting: every controller is released and removed, and everyone is told. */
    public stop(): void {
        if (this.stopped) return;
        this.open = false;
        clearInterval(this.watchdog);
        clearInterval(this.offerTimer);
        clearInterval(this.followTimer);
        for (const ended of this.seats.endAll()) void this.tell(ended, "stopped");
        for (const request of this.requests) void this.refuse(request.requestId, request.from, "closed");
        for (const [requestId, device] of this.checking) void this.refuse(requestId, device, "closed");
        this.pending.clear();
        this.checking.clear();
        // The last announcement: closed, nobody playing.
        void this.announce();
        this.stopped = true;
        for (const entry of this.direct.values()) {
            clearInterval(entry.restartTimer);
            entry.stream?.close();
        }
        this.direct.clear();
        for (const state of this.reopening.values()) clearTimeout(state.timer);
        this.reopening.clear();
        this.setTransport(null);
        this.seats.dispose();
        this.deps.control.off(ControlEvent.Message, this.onControl);
        this.changed();
        this.removeAllListeners();
    }
}
