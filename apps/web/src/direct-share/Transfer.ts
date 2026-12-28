import { type DirectShareApi, type DirectShareBundle } from "shared-types";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { secureRandomString } from "matrix-js-sdk/src/randomstring";
import { decodeBase64, encodeBase64 } from "matrix-js-sdk/src/matrix";

import { type DirectShareInfo } from "./content";
import { decodeManifest, type Manifest, manifestDigest, pieceCount, pieceLength, pieceMatches } from "./manifest";
import { type PeerLink, type PeerLinkCloseReason } from "./PeerLink";
import { PeerSession, type SessionHost } from "./PeerSession";
import { PieceSet } from "./PieceSet";
import { isPlayable } from "./playable";
import { type DirectShareSignal, type SignalSender } from "./Signaling";
import { clearSteadyTimer, setSteadyInterval, setSteadyTimeout, type SteadyTimer } from "../utils/steadyTimers";

const logger = rootLogger.getChild("DirectShare");

/** How many people a device uploads one share to at once; more wait and try again. */
export const MAX_UPLOAD_PEERS = 16;
/** How many people a download connects to at once. */
const MAX_DOWNLOAD_PEERS = 6;
/** How long a device that has the files may take to answer before it counts as offline. */
const ANSWER_TIMEOUT_MS = 15_000;
/** How long a requested piece may go without any of it arriving before it is asked of someone else. */
const PIECE_STALL_MS = 20_000;
/** How long the pieces a download has are kept unsaved, at most. */
const SAVE_DELAY_MS = 1_000;
/** How long a download runs before it says how long is left. */
const ETA_SETTLE_MS = 2_000;
/** Pieces from one person that fail their check before they are no longer asked for any. */
const MAX_STRIKES = 3;
/** How much of a video is asked for in order, from where someone watches it on. */
const WATCH_AHEAD = 16 * 1024 * 1024;
/** How long the piece a video is held up at may go without any of it arriving before a second person is asked too. */
const WATCH_STALL_MS = 1_500;
/** Recently read pieces kept in memory, so several people downloading at once each cost one read. */
const READ_CACHE_PIECES = 8;

/** What the rest of the app gives a transfer. */
export interface TransferContext {
    api: DirectShareApi;
    /** This user and device. */
    self: SignalSender;
    /** A new, unconnected direct connection. */
    newLink(): Promise<PeerLink>;
    sendSignal(to: SignalSender, signal: Omit<DirectShareSignal, "v" | "ts">): Promise<boolean>;
    /** Whether this device is in a call. */
    calm(): boolean;
    /** Something about the transfer changed that people may see. */
    changed(transfer: Transfer): void;
    /** A download finished, and this device helps share it. */
    announceHave(transfer: DownloadTask): void;
}

/**
 * What people see about a share on this device:
 * - sharing: this device shares it; `to` are the people downloading from it now.
 * - stopped: this device stopped sharing it.
 * - changed: the files changed on this device after being shared, so they can no longer be shared.
 * - idle: not downloaded here; nothing is happening.
 * - connecting: reaching the people who have it.
 * - waiting: everyone who has it is offline; it starts as soon as one comes online.
 * - unreachable: someone who has it is online, but the two computers cannot connect directly.
 * - downloading, paused, checking (the whole download is read back and checked), complete.
 * - failed: see `reason`.
 */
export type TransferStatus =
    | {
          state: "sharing";
          /** How much of it each has, from 0 to 1. */
          to: Array<{ userId: string; progress: number }>;
          rate: number;
      }
    | { state: "stopped" }
    | { state: "changed" }
    | { state: "idle" }
    /** `to`: who is being connected to. */
    | { state: "connecting"; to: string[] }
    | { state: "waiting" }
    | { state: "unreachable" }
    | {
          state: "downloading";
          done: number;
          rate: number;
          /** Seconds left, if the speed is known. */
          eta: number | null;
          /** How many bytes came from each person, first come first. */
          from: Array<{ userId: string; bytes: number }>;
      }
    | { state: "paused"; done: number }
    | { state: "checking" }
    | { state: "complete"; peers: number; rate: number }
    | {
          state: "failed";
          reason: "no_space" | "stopped" | "changed" | "error";
          /** For no_space: the bytes needed and free. */
          needed?: number;
          free?: number | null;
      };

/** The page's state about a bundle, kept by the desktop host. */
export type StoredTransfer = (
    | {
          v: 1;
          role: "share";
          roomId: string;
          eventId?: string;
          info: DirectShareInfo;
          manifest: string;
          status: "active" | "stopped" | "changed";
      }
    | {
          v: 1;
          role: "download";
          roomId: string;
          eventId: string;
          /** Who shared it. */
          sender: string;
          info: DirectShareInfo;
          manifest: string;
          pieces: string;
          status: "downloading" | "paused" | "complete";
          /** Whether this device helps share it once it has it. */
          help: boolean;
          /** How many bytes came from each person, while it is not complete. */
          from?: Record<string, number>;
      }
) & {
    /** The account and session it belongs to, so another sign-in on this computer leaves it alone. */
    owner?: string;
};

/** The {@link StoredTransfer.owner} of a session. */
export function ownerOf(self: SignalSender): string {
    return `${self.userId} ${self.deviceId}`;
}

function errorCode(error: unknown): string | undefined {
    const match = /direct-share:(\w+)/.exec(String((error as Error)?.message ?? error));
    return match?.[1];
}

/** What a share and a download have in common: the manifest, the pieces on this device, and the connections. */
export abstract class Transfer implements SessionHost {
    public readonly sessions = new Set<PeerSession>();
    protected known: { manifest: Manifest; bytes: Uint8Array } | undefined;
    protected have: PieceSet | undefined;
    public bundle: DirectShareBundle | undefined;
    private readonly readCache = new Map<number, Promise<Uint8Array>>();
    protected disposed = false;
    /** The devices whose last connection could not be opened: the next one takes its time to find every address. */
    protected readonly unreached = new Set<string>();

    protected constructor(
        protected readonly context: TransferContext,
        public readonly info: DirectShareInfo,
        public readonly roomId: string,
        public eventId: string | undefined,
    ) {}

    public get shareId(): string {
        return this.info.id;
    }

    public manifest(): { manifest: Manifest; bytes: Uint8Array } | undefined {
        return this.known;
    }

    public pieces(): PieceSet | undefined {
        return this.have;
    }

    public calm(): boolean {
        return this.context.calm();
    }

    public abstract mayUpload(): boolean;

    /** What people see about it. */
    public abstract get status(): TransferStatus;

    public readPiece(index: number): Promise<Uint8Array> {
        const cached = this.readCache.get(index);
        if (cached) {
            this.readCache.delete(index);
            this.readCache.set(index, cached);
            return cached;
        }
        const { manifest } = this.known!;
        const read = this.context.api.read(this.bundle!.id, index * manifest.pieceSize, pieceLength(manifest, index));
        read.catch(() => this.readCache.delete(index));
        this.readCache.set(index, read);
        while (this.readCache.size > READ_CACHE_PIECES) this.readCache.delete(this.readCache.keys().next().value!);
        return read;
    }

    public onManifest(_session: PeerSession, _bytes: Uint8Array): void {}

    public onPiece(_session: PeerSession, _index: number, _bytes: Uint8Array): void {}

    public onSessionChange(session: PeerSession): void {
        // Nobody needs to stay connected to someone who has everything, once nothing is moving between them.
        if (
            this.have?.complete &&
            session.remotePieces?.complete &&
            !session.isUploading &&
            session.inFlight.size === 0
        ) {
            session.close();
        }
        this.context.changed(this);
    }

    public onReadFailed(_session: PeerSession, error: unknown): void {
        logger.warn(`Could not read a piece of ${this.shareId}`, error);
    }

    public onGone(_session: PeerSession, _reason: "stopped" | "changed"): void {}

    public onClose(session: PeerSession, reason: PeerLinkCloseReason): void {
        this.sessions.delete(session);
        if (reason === "unreachable") this.unreached.add(holderKey(session.peer));
        else if (session.opened) this.unreached.delete(holderKey(session.peer));
        this.context.changed(this);
    }

    /** Whether the last connection with a device could not be opened, or one has not opened so far. */
    protected isHardToReach(peer: SignalSender): boolean {
        const key = holderKey(peer);
        return (
            this.unreached.has(key) ||
            [...this.sessions].some((session) => !session.opened && holderKey(session.peer) === key)
        );
    }

    /** The others' calls changed: tell each connection. */
    public onCalmChanged(): void {
        for (const session of this.sessions) session.updateCalm();
    }

    /** Upload speed to everyone, in bytes per second. */
    protected uploadRate(): number {
        let rate = 0;
        for (const session of this.sessions) rate += session.uploadRate();
        return rate;
    }

    /** The people downloading from this device now, and how much of it each has, from 0 to 1. */
    protected uploadingTo(): Array<{ userId: string; progress: number }> {
        const people = new Map<string, number>();
        for (const session of this.sessions) {
            if (!session.isUploading) continue;
            // Someone who does not help share it does not say which pieces they have, so count what was sent too.
            const pieces = session.remotePieces;
            const progress = Math.max(
                pieces && pieces.length > 0 ? pieces.count / pieces.length : 0,
                this.info.size > 0 ? Math.min(1, session.sentBytes / this.info.size) : 0,
            );
            people.set(session.peer.userId, Math.max(progress, people.get(session.peer.userId) ?? 0));
        }
        return [...people].map(([userId, progress]) => ({ userId, progress }));
    }

    /**
     * Someone who wants the files asks this device to connect.
     * @returns Whether the offer was answered.
     */
    public async acceptOffer(from: SignalSender, signal: DirectShareSignal): Promise<boolean> {
        if (!this.mayUpload() || !this.known) {
            await this.context.sendSignal(from, {
                ...this.signalBase(signal.session),
                kind: "decline",
                reason: "stopped",
            });
            return false;
        }
        const uploading = [...this.sessions].filter((session) => !session.closed).length;
        if (uploading >= MAX_UPLOAD_PEERS) {
            await this.context.sendSignal(from, {
                ...this.signalBase(signal.session),
                kind: "decline",
                reason: "busy",
            });
            return false;
        }
        let link: PeerLink | undefined;
        try {
            link = await this.context.newLink();
            const sdp = await link.acceptOffer(signal.sdp!, this.isHardToReach(from));
            const session = new PeerSession(link, from, this);
            this.sessions.add(session);
            await this.context.sendSignal(from, { ...this.signalBase(signal.session), kind: "answer", sdp });
            this.context.changed(this);
            return true;
        } catch (error) {
            logger.warn("Could not answer an offer", error);
            link?.close();
            return false;
        }
    }

    protected signalBase(session: string): Pick<DirectShareSignal, "share" | "room" | "session"> {
        return { share: this.shareId, room: this.roomId, session };
    }

    /** Closes every connection. */
    protected closeSessions(gone?: "stopped" | "changed"): void {
        for (const session of Array.from(this.sessions)) {
            if (gone) session.gone(gone);
            else session.close();
        }
    }

    public dispose(): void {
        this.disposed = true;
        this.closeSessions();
    }

    public abstract stored(): StoredTransfer;

    /** Saves the transfer's state with its bundle, so it outlives a restart. */
    protected async save(): Promise<void> {
        if (!this.bundle || this.disposed) return;
        try {
            await this.context.api.setState(this.bundle.id, JSON.stringify(this.stored()));
        } catch (error) {
            logger.warn("Could not save a transfer", error);
        }
    }
}

/** A share of files on this device. */
export class ShareTask extends Transfer {
    private state: "active" | "stopped" | "changed" = "active";

    public constructor(
        context: TransferContext,
        info: DirectShareInfo,
        roomId: string,
        eventId: string | undefined,
        bundle: DirectShareBundle,
        manifest: { manifest: Manifest; bytes: Uint8Array },
        state: "active" | "stopped" | "changed" = "active",
    ) {
        super(context, info, roomId, eventId);
        this.bundle = bundle;
        this.known = manifest;
        this.have = PieceSet.full(pieceCount(manifest.manifest.size, manifest.manifest.pieceSize));
        this.state = state;
    }

    public mayUpload(): boolean {
        return this.state === "active";
    }

    public get status(): TransferStatus {
        if (this.state !== "active") return { state: this.state };
        return { state: "sharing", to: this.uploadingTo(), rate: this.uploadRate() };
    }

    public setEventId(eventId: string): void {
        this.eventId = eventId;
        void this.save();
    }

    /** Stops sharing: says so to everyone connected, and turns away everyone who asks later. */
    public stop(): void {
        if (this.state !== "active") return;
        this.state = "stopped";
        this.closeSessions("stopped");
        void this.save();
        this.context.changed(this);
    }

    public onReadFailed(session: PeerSession, error: unknown): void {
        super.onReadFailed(session, error);
        if (errorCode(error) !== "changed" || this.state !== "active") return;
        this.state = "changed";
        this.closeSessions("changed");
        void this.save();
        this.context.changed(this);
    }

    public async acceptOffer(from: SignalSender, signal: DirectShareSignal): Promise<boolean> {
        if (this.state === "changed") {
            await this.context.sendSignal(from, {
                ...this.signalBase(signal.session),
                kind: "decline",
                reason: "changed",
            });
            return false;
        }
        return super.acceptOffer(from, signal);
    }

    public stored(): StoredTransfer {
        return {
            v: 1,
            role: "share",
            roomId: this.roomId,
            eventId: this.eventId,
            info: this.info,
            manifest: encodeBase64(this.known!.bytes),
            status: this.state,
            owner: ownerOf(this.context.self),
        };
    }
}

/** Someone who has a share's files, and how reaching them has gone. */
interface Holder extends SignalSender {
    /** The connection attempt waiting for an answer. */
    pending?: { session: string; link: PeerLink; timer: SteadyTimer };
    /** Whether a connection attempt is being set up, before it waits for an answer. */
    connecting?: boolean;
    /** The session of the last offer they found too old and answered with "online", for the offer that replaces it. */
    foundOld?: string;
    /** Whether they were asked again at once after an answer that came too late, which is only worth doing once. */
    triedAfterLate?: boolean;
    /** Whether they ever answered, meaning they were online. */
    answered: boolean;
    /** Whether the last connection with them could not be opened. */
    unreachable: boolean;
    /** When to try them again. */
    retryAt: number;
    /** Failed attempts in a row, for how long to wait before the next. */
    failures: number;
    /** They no longer share it, or their files changed. */
    gone?: "stopped" | "changed";
    /** Sent pieces that did not match, too often. */
    banned: boolean;
}

function holderKey(sender: SignalSender): string {
    return `${sender.userId}|${sender.deviceId}`;
}

/** A download of a share, which also shares what it has with others when this device helps share. */
export class DownloadTask extends Transfer {
    private readonly holders = new Map<string, Holder>();
    private state: "idle" | "active" | "paused" | "checking" | "complete" | "failed" = "idle";
    private failure: Extract<TransferStatus, { state: "failed" }> | undefined;
    private timer: SteadyTimer | undefined;
    private saveTimer: SteadyTimer | undefined;
    /** Pieces received and checked, waiting to be written; written one after another. */
    private writing: Promise<void> = Promise.resolve();
    private finishing = false;
    /** How many bytes came from each person. */
    private readonly receivedFrom = new Map<string, number>();
    /** Where someone watching the video needs bytes, the most wanted first; none for other files. */
    private wanted: number[] = [];
    /** Pieces that arrived and are being checked and written, so nobody is asked for them again. */
    private readonly arriving = new Set<number>();

    /**
     * @param sender - Who shared it.
     * @param help - Whether this device shares the pieces it has with others.
     */
    public constructor(
        context: TransferContext,
        info: DirectShareInfo,
        roomId: string,
        eventId: string,
        public readonly sender: string,
        public help: boolean,
    ) {
        super(context, info, roomId, eventId);
        // A player starts with the beginning of a video, and many keep what it needs to know at the end.
        if (isPlayable(info) && info.size > 0) this.wanted = [0, info.size - 1];
        this.addHolder({ userId: sender, deviceId: info.device_id });
    }

    /** Restores a download saved before a restart. */
    public static restore(
        context: TransferContext,
        bundle: DirectShareBundle,
        stored: Extract<StoredTransfer, { role: "download" }>,
    ): DownloadTask {
        const task = new DownloadTask(context, stored.info, stored.roomId, stored.eventId, stored.sender, stored.help);
        task.bundle = bundle;
        const bytes = decodeBase64(stored.manifest);
        const manifest = decodeManifest(bytes);
        task.known = { manifest, bytes };
        const count = pieceCount(manifest.size, manifest.pieceSize);
        task.have = stored.status === "complete" ? PieceSet.full(count) : PieceSet.fromBase64(count, stored.pieces);
        for (const [userId, received] of Object.entries(stored.from ?? {})) task.receivedFrom.set(userId, received);
        task.state = stored.status === "complete" ? "complete" : stored.status === "paused" ? "paused" : "idle";
        // The desktop host only knows about the pieces written since it started.
        if (!bundle.complete && isPlayable(stored.info)) {
            void context.api
                .setPieces?.(bundle.id, manifest.pieceSize, task.have.toBytes())
                .catch((error) => logger.warn("Could not say which pieces are here", error));
        }
        return task;
    }

    public get isComplete(): boolean {
        return this.state === "complete";
    }

    public mayUpload(): boolean {
        return this.help && !!this.have && this.have.count > 0 && this.state !== "failed";
    }

    /** Adds someone who has the files, as their device says in the room. */
    public addHolder(sender: SignalSender): void {
        if (sender.userId === this.context.self.userId && sender.deviceId === this.context.self.deviceId) return;
        const key = holderKey(sender);
        if (this.holders.has(key)) return;
        this.holders.set(key, {
            ...sender,
            answered: false,
            unreachable: false,
            retryAt: 0,
            failures: 0,
            banned: false,
        });
        this.tick();
    }

    /** Someone stopped having the files. The person who shared them is never removed: they may come back online. */
    public removeHolder(sender: SignalSender): void {
        if (sender.userId === this.sender && sender.deviceId === this.info.device_id) return;
        const holder = this.holders.get(holderKey(sender));
        if (!holder) return;
        holder.pending?.link.close();
        this.holders.delete(holderKey(sender));
        this.context.changed(this);
    }

    /** Starts or resumes the download. */
    public start(): void {
        if (this.state === "complete" || this.state === "checking") return;
        this.state = "active";
        this.failure = undefined;
        for (const holder of this.holders.values()) {
            holder.retryAt = 0;
            holder.failures = 0;
            if (holder.gone === "stopped") holder.gone = undefined;
        }
        this.timer ??= setSteadyInterval(() => this.tick(), 1_000);
        void this.save();
        this.tick();
        if (this.have?.complete) void this.finish();
    }

    public pause(): void {
        if (this.state !== "active") return;
        this.state = "paused";
        this.stopConnecting();
        // Keep sharing with others what is already here, but stop downloading.
        for (const session of Array.from(this.sessions)) {
            for (const piece of Array.from(session.inFlight.keys())) session.cancel(piece);
            if (!this.mayUpload()) session.close();
        }
        void this.save();
        this.context.changed(this);
    }

    /** Stops sharing the files with others; they stay on this device. */
    public stopHelping(): void {
        if (!this.help) return;
        this.help = false;
        for (const session of Array.from(this.sessions)) if (session.inFlight.size === 0) session.close();
        void this.save();
        this.context.changed(this);
    }

    /** Starts again after a failure. */
    public retry(): void {
        if (this.state !== "failed") return;
        this.start();
    }

    private stopConnecting(): void {
        clearSteadyTimer(this.timer);
        this.timer = undefined;
        for (const holder of this.holders.values()) {
            if (holder.pending) {
                clearSteadyTimer(holder.pending.timer);
                holder.pending.link.close();
                holder.pending = undefined;
            }
        }
    }

    public dispose(): void {
        this.stopConnecting();
        clearSteadyTimer(this.saveTimer);
        super.dispose();
    }

    /** Whether the download is still getting pieces. */
    private get downloading(): boolean {
        return this.state === "active" && !this.have?.complete;
    }

    /** Connects to the people who have the files, asks for pieces, and gives up on stalled ones. */
    private tick(): void {
        if (this.disposed || !this.downloading) return;
        const now = Date.now();
        // Requests that stalled go to someone else.
        for (const session of this.sessions) {
            for (const [piece, at] of session.inFlight) {
                if (now - at > PIECE_STALL_MS) session.cancel(piece);
            }
        }
        const connected = new Set([...this.sessions].map((session) => holderKey(session.peer)));
        let active = this.sessions.size;
        for (const holder of this.holders.values()) if (holder.pending || holder.connecting) active++;
        for (const holder of this.holders.values()) {
            if (active >= MAX_DOWNLOAD_PEERS) break;
            if (holder.pending || holder.connecting || holder.gone || holder.banned) continue;
            if (connected.has(holderKey(holder))) continue;
            if (now < holder.retryAt) continue;
            active++;
            void this.connect(holder);
        }
        this.schedule();
        this.context.changed(this);
    }

    private async connect(holder: Holder): Promise<void> {
        const session = secureRandomString(16);
        // Getting the connection's servers can take a moment; meanwhile nobody else starts one to the same device.
        holder.connecting = true;
        let link: PeerLink;
        try {
            link = await this.context.newLink();
        } catch (error) {
            logger.warn("Could not set up a connection", error);
            this.retryLater(holder);
            return;
        } finally {
            holder.connecting = false;
        }
        if (this.disposed) {
            link.close();
            return;
        }
        const timer = setSteadyTimeout(() => {
            // No answer: probably offline. Their device answers "online" when it gets the offer later.
            if (holder.pending?.session !== session) return;
            holder.pending = undefined;
            link.close();
            this.retryLater(holder);
        }, ANSWER_TIMEOUT_MS);
        holder.pending = { session, link, timer };
        try {
            const sdp = await link.createOffer(this.isHardToReach(holder));
            if (holder.pending?.session !== session) return;
            const sent = await this.context.sendSignal(holder, {
                ...this.signalBase(session),
                kind: "offer",
                sdp,
                ...(holder.foundOld !== undefined ? { replaces: holder.foundOld } : {}),
            });
            if (!sent && holder.pending?.session === session) {
                clearSteadyTimer(timer);
                holder.pending = undefined;
                link.close();
                this.retryLater(holder);
            }
        } catch (error) {
            logger.warn("Could not start a connection", error);
            clearSteadyTimer(timer);
            if (holder.pending?.session === session) holder.pending = undefined;
            link.close();
            this.retryLater(holder);
        }
        this.context.changed(this);
    }

    /** Waits longer after each failure in a row: from 15 seconds up to 5 minutes. */
    private retryLater(holder: Holder): void {
        holder.failures++;
        holder.retryAt = Date.now() + Math.min(5 * 60_000, 15_000 * 2 ** (holder.failures - 1));
        this.context.changed(this);
    }

    /** Someone who has the files turned out to be online after an attempt that led nowhere: tries them again now. */
    private tryNow(holder: Holder): void {
        holder.answered = true;
        holder.retryAt = 0;
        holder.failures = 0;
        this.tick();
    }

    private isConnectedTo(holder: Holder): boolean {
        return [...this.sessions].some((session) => holderKey(session.peer) === holderKey(holder));
    }

    /** An answer, decline or "online" from someone who has the files. */
    public async onSignal(from: SignalSender, signal: DirectShareSignal): Promise<void> {
        const holder = this.holders.get(holderKey(from));
        if (!holder) return;
        switch (signal.kind) {
            case "online":
                // Their device found an offer too old to answer: it just came online, or its clock is off.
                if (holder.pending?.session === signal.session) {
                    // That is the offer still waiting here, which they will not answer any more.
                    clearSteadyTimer(holder.pending.timer);
                    holder.pending.link.close();
                    holder.pending = undefined;
                    holder.answered = true;
                    if (holder.foundOld !== undefined) {
                        // Even the offer that said it replaces an old one: an app that does not know about that yet.
                        holder.foundOld = signal.session;
                        this.retryLater(holder);
                        return;
                    }
                }
                holder.foundOld = signal.session;
                this.tryNow(holder);
                return;
            case "decline":
                if (holder.pending?.session !== signal.session) return;
                clearSteadyTimer(holder.pending.timer);
                holder.pending.link.close();
                holder.pending = undefined;
                holder.answered = true;
                if (signal.reason === "busy") {
                    this.retryLater(holder);
                } else {
                    holder.gone = signal.reason === "changed" ? "changed" : "stopped";
                    this.checkAllGone();
                }
                this.context.changed(this);
                return;
            case "answer": {
                const pending = holder.pending;
                if (!pending && !holder.connecting && !this.isConnectedTo(holder)) {
                    // Their answer came after this side stopped waiting for it. They are online, so ask again now
                    // rather than minutes later; once, as someone who is always this slow would be asked forever.
                    if (holder.triedAfterLate) return;
                    holder.triedAfterLate = true;
                    this.tryNow(holder);
                    return;
                }
                if (pending?.session !== signal.session || !signal.sdp) return;
                clearSteadyTimer(pending.timer);
                holder.pending = undefined;
                holder.answered = true;
                holder.foundOld = undefined;
                holder.triedAfterLate = false;
                try {
                    await pending.link.acceptAnswer(signal.sdp);
                } catch (error) {
                    logger.warn("Could not accept an answer", error);
                    pending.link.close();
                    this.retryLater(holder);
                    return;
                }
                if (!this.downloading && !this.mayUpload()) {
                    pending.link.close();
                    return;
                }
                const session = new PeerSession(pending.link, from, this);
                this.sessions.add(session);
                this.context.changed(this);
                return;
            }
        }
    }

    /** Fails the download when everyone who had the files stopped sharing them. */
    private checkAllGone(): void {
        if (this.sessions.size > 0) return;
        const holders = [...this.holders.values()];
        if (holders.length === 0 || !holders.every((holder) => holder.gone || holder.banned)) return;
        const changed = holders.some((holder) => holder.gone === "changed");
        this.fail({ state: "failed", reason: changed ? "changed" : "stopped" });
    }

    private fail(failure: Extract<TransferStatus, { state: "failed" }>): void {
        this.state = "failed";
        this.failure = failure;
        this.stopConnecting();
        for (const session of Array.from(this.sessions)) session.close();
        this.context.changed(this);
    }

    public onSessionChange(session: PeerSession): void {
        if (session.opened && !this.known && this.downloading) session.requestManifest();
        this.schedule();
        super.onSessionChange(session);
    }

    public onGone(session: PeerSession, reason: "stopped" | "changed"): void {
        const holder = this.holders.get(holderKey(session.peer));
        if (holder) holder.gone = reason;
    }

    public onClose(session: PeerSession, reason: PeerLinkCloseReason): void {
        const wasUnreached = this.unreached.has(holderKey(session.peer));
        super.onClose(session, reason);
        const holder = this.holders.get(holderKey(session.peer));
        if (holder && !holder.gone) {
            holder.unreachable = reason === "unreachable";
            if (reason !== "closed") this.retryLater(holder);
            // A connection that worked and dropped (a network change) is tried again straight away.
            if (reason === "lost") holder.retryAt = Date.now() + 2_000;
            // The first one may have missed an address that took a while to find: the next one waits for all of them.
            if (reason === "unreachable" && !wasUnreached) holder.retryAt = 0;
        }
        this.checkAllGone();
        this.schedule();
    }

    public async onManifest(session: PeerSession, bytes: Uint8Array): Promise<void> {
        if (this.known || this.disposed) return;
        if ((await manifestDigest(bytes)) !== this.info.manifest) {
            logger.warn(`${session.peer.userId} sent a manifest that does not match the share`);
            const holder = this.holders.get(holderKey(session.peer));
            if (holder) holder.banned = true;
            session.close();
            return;
        }
        let manifest: Manifest;
        try {
            manifest = decodeManifest(bytes);
        } catch (error) {
            logger.warn("The share's manifest is malformed", error);
            this.fail({ state: "failed", reason: "error" });
            return;
        }
        if (this.known) return;
        this.known = { manifest, bytes };
        this.have = new PieceSet(pieceCount(manifest.size, manifest.pieceSize));
        try {
            this.bundle = await this.context.api.createDownload(manifest.name, manifest.kind, manifest.files);
        } catch (error) {
            this.known = undefined;
            this.have = undefined;
            if (errorCode(error) === "no_space") {
                this.fail({
                    state: "failed",
                    reason: "no_space",
                    needed: manifest.size,
                    free: await this.context.api.freeSpace().catch(() => null),
                });
            } else {
                logger.warn("Could not make room for the download", error);
                this.fail({ state: "failed", reason: "error" });
            }
            return;
        }
        await this.save();
        for (const other of this.sessions) other.onManifestKnown();
        if (this.have.complete) void this.finish();
        this.schedule();
        this.context.changed(this);
    }

    /** The video is held up at these bytes, the most wanted first: gets them before anything else. */
    public want(offsets: number[]): void {
        if (offsets.length === 0) return;
        this.wanted = offsets;
        if (!this.downloading || !this.known) return;
        const { pieceSize } = this.known.manifest;
        const at = Math.floor(offsets[0] / pieceSize);
        const asked = [...this.sessions].some((session) => session.inFlight.has(at));
        if (!asked && !this.have?.has(at) && !this.arriving.has(at)) {
            // The player jumped: what was asked for before would come first, so take it back. The first request of each
            // person stays, as it may be on its way already.
            const near = new Set(this.watchOrder(pieceSize));
            for (const session of this.sessions) {
                for (const piece of [...session.inFlight.keys()].slice(1)) if (!near.has(piece)) session.cancel(piece);
            }
        }
        this.schedule();
    }

    /** The pieces someone watching needs, in the order they need them: where the video is held up, then what follows. */
    private watchOrder(pieceSize: number): number[] {
        const starts = this.wanted.map((offset) => Math.floor(offset / pieceSize));
        const ahead = Math.max(4, Math.ceil(WATCH_AHEAD / pieceSize));
        const order = new Set(starts);
        for (const start of starts) for (let step = 1; step < ahead; step++) order.add(start + step);
        return [...order];
    }

    /** Asks each connection for pieces it has that are missing here: first those to watch, then the rarest. */
    private schedule(): void {
        if (!this.downloading || !this.known || !this.have) return;
        const { manifest } = this.known;
        const have = this.have;
        const open = [...this.sessions].filter((session) => session.opened && !session.closed && session.remotePieces);
        if (open.length === 0) return;
        const count = have.length;
        const now = Date.now();
        const inFlight = new Map<number, number>();
        for (const session of open) {
            for (const piece of session.inFlight.keys()) inFlight.set(piece, (inFlight.get(piece) ?? 0) + 1);
        }
        let missing = 0;
        const here = (piece: number): boolean => have.has(piece) || this.arriving.has(piece);
        for (let piece = 0; piece < count; piece++) if (!here(piece) && !inFlight.has(piece)) missing++;
        // Near the end, ask a second person for pieces already asked for, so one slow person does not hold it up.
        const endgame = missing === 0;
        const toWatch = this.watchOrder(manifest.pieceSize).filter((piece) => piece < count && !here(piece));
        const heldUp = new Set(this.wanted.map((offset) => Math.floor(offset / manifest.pieceSize)));
        const stalled = (piece: number): boolean =>
            open.every((session) => now - (session.inFlight.get(piece) ?? 0) > WATCH_STALL_MS);
        for (const session of open) {
            // Enough requests to keep about two seconds of this person's speed coming, at least four pieces.
            const window = Math.max(4, Math.min(32, Math.ceil((session.downloadRate() * 2) / manifest.pieceSize) + 2));
            const start = Math.floor(Math.random() * count);
            while (session.inFlight.size < window) {
                const next = toWatch.find((piece) => {
                    if (session.inFlight.has(piece) || !session.remotePieces!.has(piece)) return false;
                    const asked = inFlight.get(piece) ?? 0;
                    return asked === 0 || (asked === 1 && heldUp.has(piece) && stalled(piece));
                });
                let best = next ?? -1;
                let bestRarity = Infinity;
                for (let step = 0; step < (next === undefined ? count : 0); step++) {
                    const piece = (start + step) % count;
                    if (here(piece) || session.inFlight.has(piece) || !session.remotePieces!.has(piece)) continue;
                    const asked = inFlight.get(piece) ?? 0;
                    if (asked > (endgame ? 1 : 0)) continue;
                    let rarity = 0;
                    for (const other of open) if (other.remotePieces!.has(piece)) rarity++;
                    if (rarity < bestRarity) {
                        best = piece;
                        bestRarity = rarity;
                        if (rarity === 1) break;
                    }
                }
                if (best < 0) break;
                session.request(best);
                inFlight.set(best, (inFlight.get(best) ?? 0) + 1);
            }
        }
    }

    public async onPiece(session: PeerSession, index: number, bytes: Uint8Array): Promise<void> {
        if (!this.known || !this.have || this.have.has(index) || this.arriving.has(index) || !this.bundle) return;
        this.arriving.add(index);
        if (!(await pieceMatches(this.known.manifest, index, bytes))) {
            this.arriving.delete(index);
            session.strikes++;
            logger.warn(`A piece from ${session.peer.userId} did not match (${session.strikes})`);
            if (session.strikes >= MAX_STRIKES) {
                const holder = this.holders.get(holderKey(session.peer));
                if (holder) holder.banned = true;
                session.close();
            }
            this.schedule();
            return;
        }
        // Someone else may have been asked for it too.
        for (const other of this.sessions) if (other !== session) other.cancel(index);
        const bundle = this.bundle;
        const offset = index * this.known.manifest.pieceSize;
        this.writing = this.writing.then(async () => {
            if (this.disposed || !this.have || this.have.has(index)) return;
            try {
                await this.context.api.write(bundle.id, offset, bytes);
            } catch (error) {
                this.arriving.delete(index);
                if (errorCode(error) === "no_space") {
                    this.fail({
                        state: "failed",
                        reason: "no_space",
                        needed: this.known!.manifest.size,
                        free: await this.context.api.freeSpace().catch(() => null),
                    });
                } else {
                    logger.warn("Could not write a piece", error);
                    this.fail({ state: "failed", reason: "error" });
                }
                return;
            }
            this.have.add(index);
            this.arriving.delete(index);
            const { userId } = session.peer;
            this.receivedFrom.set(userId, (this.receivedFrom.get(userId) ?? 0) + bytes.length);
            for (const other of this.sessions) other.announce(index);
            this.saveSoon();
            if (this.have.complete) void this.finish();
        });
        this.schedule();
        this.context.changed(this);
    }

    private saveSoon(): void {
        if (this.saveTimer) return;
        this.saveTimer = setSteadyTimeout(() => {
            this.saveTimer = undefined;
            void this.save();
        }, SAVE_DELAY_MS);
    }

    /** Reads the whole download back from disk to check it, then gives it its final name. */
    private async finish(): Promise<void> {
        if (this.finishing || this.state === "complete" || !this.bundle || !this.known) return;
        this.finishing = true;
        this.state = "checking";
        this.stopConnecting();
        for (const session of this.sessions)
            for (const piece of Array.from(session.inFlight.keys())) session.cancel(piece);
        this.context.changed(this);
        try {
            await this.writing;
            const { manifest } = this.known;
            const bad = await this.context.api.verify(this.bundle.id, manifest.pieceSize, manifest.hashes);
            if (bad.length > 0) {
                logger.warn(`${bad.length} pieces did not match on disk; downloading them again`);
                for (const piece of bad) this.have!.delete(piece);
                this.finishing = false;
                this.start();
                return;
            }
            this.bundle = await this.context.api.finish(this.bundle.id);
            this.state = "complete";
            await this.save();
            if (this.help) this.context.announceHave(this);
            else this.closeSessions();
        } catch (error) {
            logger.warn("Could not finish the download", error);
            this.fail({ state: "failed", reason: "error" });
        } finally {
            this.finishing = false;
        }
        for (const session of Array.from(this.sessions)) this.onSessionChange(session);
        this.context.changed(this);
    }

    public get status(): TransferStatus {
        const now = Date.now();
        switch (this.state) {
            case "complete":
                return { state: "complete", peers: this.uploadingTo().length, rate: this.uploadRate() };
            case "checking":
                return { state: "checking" };
            case "failed":
                return this.failure ?? { state: "failed", reason: "error" };
            case "idle":
                return { state: "idle" };
            case "paused":
                return { state: "paused", done: this.doneBytes() };
        }
        const downloading = [...this.sessions].filter((session) => session.opened && !session.closed);
        if (downloading.length > 0 && this.known) {
            const done = this.doneBytes();
            const left = this.known.manifest.size - done;
            // Measured over the last few seconds, which keeps the time left steady.
            const rate = downloading.reduce((total, session) => total + session.downloadRate(now), 0);
            // The speed climbs for the first moments of a download, so a time left from then would be far too long.
            const settled = downloading.some((session) => session.receivingFor(now) >= ETA_SETTLE_MS);
            return {
                state: "downloading",
                done,
                rate,
                eta: settled && rate > 1024 ? Math.ceil(left / rate) : null,
                from: [...this.receivedFrom].map(([userId, bytes]) => ({ userId, bytes })),
            };
        }
        const holders = [...this.holders.values()].filter((holder) => !holder.gone && !holder.banned);
        // Trying someone again after they did not answer keeps saying they are offline, rather than flicking to
        // "connecting" with every retry.
        const trying = [
            ...[...this.sessions].map((session) => session.peer.userId),
            ...holders.filter((holder) => holder.pending && holder.failures === 0).map((holder) => holder.userId),
        ];
        if (trying.length > 0) return { state: "connecting", to: [...new Set(trying)] };
        if (holders.some((holder) => holder.answered && holder.unreachable)) return { state: "unreachable" };
        return { state: "waiting" };
    }

    /** The bytes downloaded, counting pieces on their way. */
    private doneBytes(): number {
        if (!this.known || !this.have) return 0;
        const { manifest } = this.known;
        let done = this.have.count * manifest.pieceSize;
        const last = this.have.length - 1;
        if (last >= 0 && this.have.has(last)) done -= manifest.pieceSize - pieceLength(manifest, last);
        for (const session of this.sessions) done += session.partialBytes;
        return Math.min(done, manifest.size);
    }

    public stored(): StoredTransfer {
        return {
            v: 1,
            role: "download",
            roomId: this.roomId,
            eventId: this.eventId!,
            sender: this.sender,
            info: this.info,
            manifest: encodeBase64(this.known!.bytes),
            pieces: this.have!.toBase64(),
            status: this.state === "complete" ? "complete" : this.state === "paused" ? "paused" : "downloading",
            help: this.help,
            ...(this.state === "complete" ? {} : { from: Object.fromEntries(this.receivedFrom) }),
            owner: ownerOf(this.context.self),
        };
    }
}
