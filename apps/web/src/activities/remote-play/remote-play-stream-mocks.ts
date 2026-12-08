// Stand-ins for direct game connections (`RemotePlayStream`), for the remote play tests: a host's offer and a
// guest's answer find each other by their descriptions, and packets cross between the two ends.

import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import type { StreamOptions, StreamSettings, StreamStats } from "./RemotePlayStream";

type Events = {
    changed: () => void;
    packet: (packet: Uint8Array) => void;
    cursor: (message: string) => void;
    closed: () => void;
};

/** What the fake network does. Reset before each test. */
export const fakeDirect = {
    /** Whether an answered offer connects; false is a firewall between the two. */
    reachable: true,
    hosts: new Map<string, FakeHostStream>(),
    guests: new Map<string, FakeGuestStream>(),
    reset(): void {
        this.reachable = true;
        this.hosts.clear();
        this.guests.clear();
    },
};

/** Stands in for the game's picture. */
export const FAKE_PICTURE = { id: "picture" } as unknown as MediaStream;
/** What either end reads of a working connection. */
export const FAKE_STATS: StreamStats = {
    fps: 60,
    rttMs: 3,
    kbps: 12_000,
    codec: "H264",
    width: 1920,
    height: 1080,
    decodeMs: 1,
    encodeMs: 2,
    lossPercent: 0,
    bufferMs: 4,
    relayed: false,
    limitedBy: null,
};

/** Stands in for the game's sound. */
export const FAKE_SOUND = { id: "sound" } as unknown as MediaStream;

abstract class FakeLink extends TypedEventEmitter<keyof Events, Events> {
    public peer: FakeLink | null = null;
    /** Every packet this end sent. */
    public readonly sent: Uint8Array[] = [];
    protected connected = false;
    private closed = false;
    /** Whether the route between the two ends dropped, as a network change does. */
    protected routeLost = false;

    public get ready(): boolean {
        return this.connected && !this.closed && !this.routeLost;
    }

    public get wasConnected(): boolean {
        return this.connected;
    }

    public get lost(): boolean {
        return this.connected && !this.closed && this.routeLost;
    }

    public get stats(): StreamStats | null {
        return this.ready ? FAKE_STATS : null;
    }

    /** Drops the route between this end and the other, which stay open. */
    public dropRoute(): void {
        for (const end of [this, this.peer]) {
            if (!end) continue;
            end.routeLost = true;
            end.emit("changed");
        }
    }

    protected restoreRoute(): void {
        for (const end of [this, this.peer]) {
            if (!end) continue;
            end.routeLost = false;
            end.emit("changed");
        }
    }

    public get isClosed(): boolean {
        return this.closed;
    }

    public send(packet: Uint8Array): boolean {
        const peer = this.peer;
        if (!this.ready || !peer) return false;
        this.sent.push(packet);
        queueMicrotask(() => {
            if (!peer.isClosed) peer.emit("packet", packet);
        });
        return true;
    }

    public readonly cursorUpdates: string[] = [];

    public sendCursor(message: string): boolean {
        const peer = this.peer;
        if (!this.ready || !peer) return false;
        this.cursorUpdates.push(message);
        queueMicrotask(() => {
            if (!peer.isClosed) peer.emit("cursor", message);
        });
        return true;
    }

    /** Links two ends, as a successful connection does. */
    public static link(a: FakeLink, b: FakeLink): void {
        a.peer = b;
        b.peer = a;
        a.connected = b.connected = true;
        a.emit("changed");
        b.emit("changed");
    }

    /** Closes this end; the other end's connection fails shortly after. */
    public close(): void {
        if (this.closed) return;
        this.closed = true;
        this.emit("closed");
        this.removeAllListeners();
        const peer = this.peer;
        this.peer = null;
        if (peer) queueMicrotask(() => peer.close());
    }
}

export class FakeHostStream extends FakeLink {
    private static count = 0;
    public tracks: readonly MediaStreamTrack[] = [];
    private offeredWithoutSound = true;

    public static async offer(
        tracks: readonly MediaStreamTrack[],
        options: StreamOptions,
    ): Promise<{ stream: FakeHostStream; sdp: string }> {
        const stream = new FakeHostStream();
        stream.settings = options.settings;
        stream.tracks = tracks;
        stream.offeredWithoutSound = !tracks.some((track) => track.kind === "audio");
        const sdp = `offer-${++FakeHostStream.count}`;
        fakeDirect.hosts.set(sdp, stream);
        return { stream, sdp };
    }

    /**
     * Takes the share's tracks as they are now. Like the real one, sound added to a connection made without any needs
     * a new connection.
     */
    public async useTracks(tracks: readonly MediaStreamTrack[]): Promise<boolean> {
        if (this.isClosed) return true;
        const had = this.tracks.some((track) => track.kind === "audio");
        const has = tracks.some((track) => track.kind === "audio");
        if (has && !had && this.offeredWithoutSound) return false;
        this.tracks = tracks;
        return true;
    }

    /** The settings this end sends with. */
    public settings: StreamSettings | undefined;

    public async applySettings(settings: StreamSettings): Promise<boolean> {
        const codecChanged = settings.codec !== (this.settings?.codec ?? null);
        this.settings = settings;
        return !codecChanged;
    }

    /** Every route restart this end offered. */
    public readonly restarts: string[] = [];

    public async restart(): Promise<string | null> {
        if (this.isClosed) return null;
        const sdp = `restart-${++FakeHostStream.count}`;
        this.restarts.push(sdp);
        fakeDirect.hosts.set(sdp, this);
        return sdp;
    }

    public async accept(sdp: string): Promise<void> {
        if (sdp.startsWith("answer-to-restart-")) {
            if (!this.isClosed && fakeDirect.reachable && this.peer) this.restoreRoute();
            return;
        }
        const guest = fakeDirect.guests.get(sdp);
        if (!guest || this.isClosed || guest.isClosed || !fakeDirect.reachable) return;
        FakeLink.link(this, guest);
    }
}

export class FakeGuestStream extends FakeLink {
    public static async answer(
        sdp: string,
        _options: StreamOptions,
    ): Promise<{ stream: FakeGuestStream; sdp: string }> {
        if (!fakeDirect.hosts.has(sdp)) throw new Error("Unknown offer");
        const stream = new FakeGuestStream();
        const answer = `answer-to-${sdp}`;
        fakeDirect.guests.set(answer, stream);
        return { stream, sdp: answer };
    }

    public get picture(): MediaStream | null {
        return this.ready ? FAKE_PICTURE : null;
    }

    public async renegotiate(sdp: string): Promise<string> {
        if (this.isClosed || fakeDirect.hosts.get(sdp) !== this.peer) throw new Error("Unknown offer");
        return `answer-to-${sdp}`;
    }

    /** The host's sound, when it sends one. */
    public get sound(): MediaStream | null {
        const host = this.peer instanceof FakeHostStream ? this.peer : null;
        return this.ready && host?.tracks.some((track) => track.kind === "audio") ? FAKE_SOUND : null;
    }
}
