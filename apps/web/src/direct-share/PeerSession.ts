import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { type Manifest, pieceCount, pieceLength } from "./manifest";
import { Pacer } from "./Pacer";
import { type PeerLink, type PeerLinkCloseReason } from "./PeerLink";
import { PieceSet } from "./PieceSet";
import { type SignalSender } from "./Signaling";
import { type Frame, MAX_FRAME_DATA } from "./wire";
import { clearSteadyTimer, setSteadyInterval, setSteadyTimeout, type SteadyTimer } from "../utils/steadyTimers";

const logger = rootLogger.getChild("DirectShare");

/** How often an uploading side pings, to measure the delay its upload adds (see {@link Pacer}). */
const PING_INTERVAL_MS = 200;
/** The most bytes queued in the data channel; more would hide the delay the pings measure. */
const MAX_QUEUED = 1024 * 1024;
const MIN_QUEUED = 128 * 1024;
/** The smallest frame of piece data; frames carry about 10 ms of upload, so a slow upload never sends big bursts. */
const MIN_FRAME_DATA = 16 * 1024;
/** The biggest manifest accepted, which leaves room for the largest folders a share may have. */
const MAX_MANIFEST = 32 * 1024 * 1024;

/** How far back speeds are measured. */
const RATE_WINDOW_MS = 3000;

/**
 * Bytes per second over the measured window. A transfer that started within the window is measured from its start,
 * so a fast download does not look slow in its first seconds.
 */
function rateOf(window: Array<{ at: number; bytes: number }>, now: number): number {
    if (window.length === 0) return 0;
    const span = Math.min(RATE_WINDOW_MS, Math.max(500, now - window[0].at));
    return (window.reduce((total, entry) => total + entry.bytes, 0) * 1000) / span;
}

/** What a session needs from the share it is about, on this side. */
export interface SessionHost {
    /** The share's id. */
    readonly shareId: string;
    /** The manifest, once known. */
    manifest(): { manifest: Manifest; bytes: Uint8Array } | undefined;
    /** The pieces this side has, once the manifest is known. */
    pieces(): PieceSet | undefined;
    /** Whether this side is in a call. */
    calm(): boolean;
    /** Whether this side may upload pieces to the other. */
    mayUpload(): boolean;
    /** Reads a piece this side has. */
    readPiece(index: number): Promise<Uint8Array>;
    /** The other side sent the whole manifest. */
    onManifest(session: PeerSession, bytes: Uint8Array): void;
    /** A requested piece arrived in full. */
    onPiece(session: PeerSession, index: number, bytes: Uint8Array): void;
    /** Something changed: the other side's pieces, a refused request, the link opening or closing. */
    onSessionChange(session: PeerSession): void;
    /** Reading a piece failed because the shared files changed. */
    onReadFailed(session: PeerSession, error: unknown): void;
    /** The other side said it stopped sharing, or that its files changed. */
    onGone(session: PeerSession, reason: "stopped" | "changed"): void;
    onClose(session: PeerSession, reason: PeerLinkCloseReason): void;
}

/**
 * One direct connection about one share, seen from this side: it uploads the pieces the other side asks for and that
 * this side has, and downloads the ones this side asks for.
 */
export class PeerSession {
    /** The pieces the other side has, once the manifest is known here. */
    public remotePieces: PieceSet | undefined;
    /** What the other side sent about its pieces before the manifest was known here. */
    private pendingBits: Uint8Array | undefined;
    private readonly pendingHaves: number[] = [];
    /** Pieces requested from the other side, with when the request was made or data last arrived. */
    public readonly inFlight = new Map<number, number>();
    /** Pieces being received: their bytes so far. */
    private readonly incoming = new Map<number, { bytes: Uint8Array; received: number }>();
    private manifestParts: { bytes: Uint8Array; received: number } | undefined;
    public manifestRequested = false;
    /** Pieces the other side asked for, oldest first. */
    private readonly uploads: number[] = [];
    private uploading = false;
    private readonly pacer = new Pacer();
    private remoteCalm = false;
    private pingTimer: SteadyTimer | undefined;
    /** Bytes received recently, for the download speed. */
    private receivedWindow: Array<{ at: number; bytes: number }> = [];
    private sentWindow: Array<{ at: number; bytes: number }> = [];
    /** Pieces from this side whose hash did not match. */
    public strikes = 0;
    public opened = false;
    public closed = false;
    /** Whether the connection stays on the local network. */
    public localNetwork = false;

    public constructor(
        public readonly link: PeerLink,
        public readonly peer: SignalSender,
        private readonly host: SessionHost,
    ) {
        link.handlers = {
            onOpen: this.onOpen,
            onFrame: this.onFrame,
            onClose: this.onClose,
        };
        this.initRemotePieces();
        if (link.isOpen) this.onOpen();
    }

    private readonly onOpen = (): void => {
        if (this.opened) return;
        this.opened = true;
        this.link.send({ type: "hello", share: this.host.shareId, calm: this.host.calm() });
        this.sendPieces();
        this.updateCalm();
        void this.link.isLocalNetwork().then((local) => {
            this.localNetwork = local;
            this.host.onSessionChange(this);
        });
        this.host.onSessionChange(this);
    };

    private readonly onClose = (reason: PeerLinkCloseReason): void => {
        this.closed = true;
        clearSteadyTimer(this.pingTimer);
        this.uploads.length = 0;
        this.host.onClose(this, reason);
    };

    /** Tells the other side which pieces this side has, once the manifest is known here. */
    public sendPieces(): void {
        const pieces = this.host.pieces();
        if (pieces && this.host.mayUpload()) this.link.send({ type: "pieces", bits: pieces.toBytes() });
    }

    /** Once the manifest is known here, reads what the other side said about its pieces. */
    private initRemotePieces(): void {
        const manifest = this.host.manifest()?.manifest;
        if (!manifest || this.remotePieces) return;
        const count = pieceCount(manifest.size, manifest.pieceSize);
        this.remotePieces = PieceSet.fromBytes(count, this.pendingBits ?? new Uint8Array(0));
        for (const piece of this.pendingHaves) this.remotePieces.add(piece);
        this.pendingBits = undefined;
        this.pendingHaves.length = 0;
    }

    /** The manifest became known here: the other side's pieces can be read now, and this side's sent. */
    public onManifestKnown(): void {
        this.initRemotePieces();
        if (this.opened) this.sendPieces();
    }

    /** Tells the other side this side now has a piece. */
    public announce(piece: number): void {
        if (this.host.mayUpload()) this.link.send({ type: "have", piece });
    }

    public requestManifest(): void {
        if (this.manifestRequested) return;
        this.manifestRequested = true;
        this.link.send({ type: "manifest-request" });
    }

    public request(piece: number): void {
        this.inFlight.set(piece, Date.now());
        this.link.send({ type: "request", piece });
    }

    public cancel(piece: number): void {
        if (!this.inFlight.delete(piece)) return;
        this.incoming.delete(piece);
        this.link.send({ type: "cancel", piece });
    }

    /** Tells the other side to slow its uploads down, or not, as this side joins or leaves a call. */
    public updateCalm(): void {
        this.link.send({ type: "calm", on: this.host.calm() });
        this.pacer.setCalm(this.host.calm() || this.remoteCalm);
    }

    /** Says this side stopped sharing, and closes. */
    public gone(reason: "stopped" | "changed"): void {
        this.link.send({ type: "gone", reason });
        // Give the frame a moment to leave before the connection goes.
        setTimeout(() => this.link.close(), 500);
    }

    public close(): void {
        this.link.close();
    }

    /** Download speed from this peer, in bytes per second over the last few seconds. */
    public downloadRate(now = Date.now()): number {
        this.receivedWindow = this.receivedWindow.filter((entry) => now - entry.at < RATE_WINDOW_MS);
        return rateOf(this.receivedWindow, now);
    }

    /** How long this peer has been sending without a pause, up to the measured window, in milliseconds. */
    public receivingFor(now = Date.now()): number {
        const first = this.receivedWindow.find((entry) => now - entry.at < RATE_WINDOW_MS);
        return first ? now - first.at : 0;
    }

    /** Upload speed to this peer, in bytes per second over the last few seconds. */
    public uploadRate(now = Date.now()): number {
        this.sentWindow = this.sentWindow.filter((entry) => now - entry.at < RATE_WINDOW_MS);
        return rateOf(this.sentWindow, now);
    }

    /** Whether this side is uploading to the other side right now. */
    public get isUploading(): boolean {
        return this.uploading || this.uploads.length > 0;
    }

    private readonly onFrame = (frame: Frame): void => {
        switch (frame.type) {
            case "hello":
                if (frame.share !== this.host.shareId) {
                    logger.warn("A peer connected about another share");
                    this.link.close();
                    return;
                }
                this.remoteCalm = frame.calm;
                this.pacer.setCalm(this.host.calm() || this.remoteCalm);
                break;
            case "calm":
                this.remoteCalm = frame.on;
                this.pacer.setCalm(this.host.calm() || this.remoteCalm);
                break;
            case "pieces": {
                if (this.remotePieces) {
                    this.remotePieces = PieceSet.fromBytes(this.remotePieces.length, frame.bits);
                } else {
                    this.pendingBits = frame.bits;
                }
                this.host.onSessionChange(this);
                break;
            }
            case "have":
                if (this.remotePieces) this.remotePieces.add(frame.piece);
                else if (this.pendingHaves.length < 1_000_000) this.pendingHaves.push(frame.piece);
                this.host.onSessionChange(this);
                break;
            case "manifest-request":
                void this.sendManifest();
                break;
            case "manifest":
                this.onManifestPart(frame.total, frame.offset, frame.data);
                break;
            case "request":
                this.onRequest(frame.piece);
                break;
            case "cancel": {
                const at = this.uploads.indexOf(frame.piece);
                if (at >= 0) this.uploads.splice(at, 1);
                break;
            }
            case "piece":
                this.onPiecePart(frame.piece, frame.offset, frame.data);
                break;
            case "reject":
                this.inFlight.delete(frame.piece);
                this.incoming.delete(frame.piece);
                this.remotePieces?.delete(frame.piece);
                this.host.onSessionChange(this);
                break;
            case "ping":
                this.link.send({ type: "pong", time: frame.time });
                break;
            case "pong": {
                const now = performance.now();
                if (frame.time <= now) this.pacer.onRtt(now - frame.time, now);
                break;
            }
            case "gone":
                this.host.onGone(this, frame.reason);
                this.link.close();
                break;
        }
    };

    private async sendManifest(): Promise<void> {
        const known = this.host.manifest();
        if (!known || !this.host.mayUpload()) return;
        const { bytes } = known;
        for (let offset = 0; offset < bytes.length; offset += MAX_FRAME_DATA) {
            await this.link.waitForDrain(MAX_QUEUED);
            if (this.closed) return;
            this.link.send({
                type: "manifest",
                total: bytes.length,
                offset,
                data: bytes.subarray(offset, offset + MAX_FRAME_DATA),
            });
        }
    }

    private onManifestPart(total: number, offset: number, data: Uint8Array): void {
        if (!this.manifestRequested || this.host.manifest()) return;
        if (total > MAX_MANIFEST || total === 0) {
            this.link.close();
            return;
        }
        this.manifestParts ??= { bytes: new Uint8Array(total), received: 0 };
        const parts = this.manifestParts;
        if (parts.bytes.length !== total || offset + data.length > total) {
            this.link.close();
            return;
        }
        parts.bytes.set(data, offset);
        parts.received += data.length;
        if (parts.received >= total) {
            this.manifestParts = undefined;
            this.host.onManifest(this, parts.bytes);
        }
    }

    private onRequest(piece: number): void {
        const pieces = this.host.pieces();
        if (!pieces?.has(piece) || !this.host.mayUpload()) {
            this.link.send({ type: "reject", piece });
            return;
        }
        if (!this.uploads.includes(piece)) this.uploads.push(piece);
        void this.uploadLoop();
    }

    /** Sends the requested pieces one after another, paced (see {@link Pacer}), pinging while it does. */
    private async uploadLoop(): Promise<void> {
        if (this.uploading) return;
        this.uploading = true;
        this.pingTimer ??= setSteadyInterval(() => {
            if (this.isUploading) this.link.send({ type: "ping", time: performance.now() });
        }, PING_INTERVAL_MS);
        try {
            while (this.uploads.length > 0 && !this.closed) {
                const piece = this.uploads[0];
                // Reads the next piece from disk while this one goes out.
                if (this.uploads.length > 1) void this.host.readPiece(this.uploads[1]).catch(() => {});
                let bytes: Uint8Array;
                try {
                    bytes = await this.host.readPiece(piece);
                } catch (error) {
                    this.uploads.shift();
                    this.host.onReadFailed(this, error);
                    this.link.send({ type: "reject", piece });
                    continue;
                }
                const frameData = Math.floor(
                    Math.max(MIN_FRAME_DATA, Math.min(this.link.maxFrameData, this.pacer.rate / 100)),
                );
                for (let offset = 0; offset < bytes.length; offset += frameData) {
                    // Cancelled while being sent.
                    if (this.uploads[0] !== piece || this.closed) break;
                    const data = bytes.subarray(offset, offset + frameData);
                    await this.paced(data.length);
                    if (this.closed) return;
                    this.link.send({ type: "piece", piece, offset, data });
                    this.sentWindow.push({ at: Date.now(), bytes: data.length });
                }
                if (this.uploads[0] === piece) this.uploads.shift();
            }
        } finally {
            this.uploading = false;
            this.host.onSessionChange(this);
        }
    }

    /** Waits until the pacer and the data channel's queue allow sending this many bytes. */
    private async paced(bytes: number): Promise<void> {
        // A queue of about 50 ms of the current rate keeps the pings' measure honest.
        const queued = Math.min(MAX_QUEUED, Math.max(MIN_QUEUED, this.pacer.rate * 0.05));
        await this.link.waitForDrain(queued);
        for (;;) {
            const wait = this.pacer.delayFor(bytes, performance.now());
            if (wait === 0 || this.closed) return;
            // Not the page's timers: a hidden window would send one small burst a second.
            await new Promise<void>((resolve) => setSteadyTimeout(resolve, wait));
        }
    }

    private onPiecePart(piece: number, offset: number, data: Uint8Array): void {
        if (!this.inFlight.has(piece)) return;
        const manifest = this.host.manifest()?.manifest;
        if (!manifest) return;
        const length = pieceLength(manifest, piece);
        let entry = this.incoming.get(piece);
        if (!entry) {
            entry = { bytes: new Uint8Array(length), received: 0 };
            this.incoming.set(piece, entry);
        }
        if (offset + data.length > length) {
            this.link.close();
            return;
        }
        entry.bytes.set(data, offset);
        entry.received += data.length;
        const now = Date.now();
        this.inFlight.set(piece, now);
        this.receivedWindow.push({ at: now, bytes: data.length });
        if (entry.received >= length) {
            this.incoming.delete(piece);
            this.inFlight.delete(piece);
            this.host.onPiece(this, piece, entry.bytes);
        }
    }

    /** The bytes received of pieces still on their way, for showing progress. */
    public get partialBytes(): number {
        let total = 0;
        for (const entry of this.incoming.values()) total += entry.received;
        return total;
    }
}
