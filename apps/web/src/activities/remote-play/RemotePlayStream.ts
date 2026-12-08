import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

/**
 * A direct connection between a host and one of its players, beside the call's media server: the game picture goes
 * straight to the player with as little delay as the network allows, and the player's input straight back.
 *
 * The call's own screen share suits watching: it is encoded in several qualities for everyone, crosses the media
 * server, and the receiver smooths it with a buffer. A player wants the opposite: one quality at the full frame rate,
 * the shortest route and each frame shown the moment it is decoded. Both ends offer this connection's description
 * to each other only Olm encrypted, between the two devices of the grant, so its encryption keys are authenticated by
 * them. If the connection cannot be made, say through some firewalls, the player keeps the call's share instead.
 */

/** The label of the input channel, which the host opens. */
const INPUT_LABEL = "io.aether.remote_play.input";
/** A connection description longer than this is refused. */
export const MAX_SDP_LENGTH = 24_000;
/** How long to collect network routes before sending a description; it goes with whatever was found by then. */
const GATHER_MS = 1500;
/** Input is only worth sending now: when this much is still queued, a packet is not added. */
const MAX_QUEUED_BYTES = 4096;
/**
 * How long a connection whose route failed waits to be given a new one before it closes. Each end gives up on its own,
 * so a host or player that vanished does not hold the other's connection forever.
 */
const GIVE_UP_MS = 20_000;
/** The game picture's frame rate. */
export const STREAM_FPS = 60;
/** How often the player's statistics are read. */
const STATS_MS = 1000;

/**
 * The bitrate the host starts sending at, in kilobits a second. Left alone, a connection starts near 300 and takes
 * many seconds to grow, which a game shows as a blurry, halting start. Congestion control still lowers it at once
 * where the network cannot carry it.
 */
export const START_KBPS = 6000;

/**
 * The game sound's Opus settings, which the player asks for in its answer: stereo at a bitrate that keeps music and
 * effects clean, in 10 ms packets, half the usual, so each sound leaves the host sooner.
 */
export const SOUND_PARAMETERS = "stereo=1;sprop-stereo=1;maxaveragebitrate=192000;cbr=0";
const SOUND_PTIME = 10;
/** The game sound's bitrate ceiling, in bits a second. */
const SOUND_BITRATE = 192_000;

/** Codecs in order of preference: hardware H.264 encodes and decodes fastest on most computers. */
const CODEC_ORDER = ["video/H264", "video/AV1", "video/VP8", "video/VP9"];

/** The bitrate ceiling for a picture size and frame rate: about 0.18 bits a pixel, which keeps motion clean. */
export function streamBitrate(width: number, height: number, fps = STREAM_FPS): number {
    return Math.round(Math.min(40_000_000, Math.max(4_000_000, width * height * fps * 0.18)));
}

/** Creates a peer connection; tests replace it. */
export type PeerFactory = (config: RTCConfiguration) => RTCPeerConnection;
const defaultPeer: PeerFactory = (config) => new RTCPeerConnection(config);

export interface StreamOptions {
    iceServers: RTCIceServer[];
    createPeer?: PeerFactory;
}

/** What the player sees of the connection, about once a second. */
export interface StreamStats {
    /** Frames shown each second. */
    readonly fps: number | null;
    /** The network round trip between the two computers, in milliseconds. */
    readonly rttMs: number | null;
    /** Average decoding time of a frame, in milliseconds. */
    readonly decodeMs: number | null;
    /** The picture's bitrate, in kilobits a second. */
    readonly kbps: number | null;
    /** The codec in use, such as "H264". */
    readonly codec: string | null;
}

export enum StreamEvent {
    /** The connection opened, or its picture or statistics changed. */
    Changed = "changed",
    /** A packet arrived on the input channel. */
    Packet = "packet",
    /** The connection failed or was closed; it will not come back. */
    Closed = "closed",
}

type Events = {
    [StreamEvent.Changed]: () => void;
    [StreamEvent.Packet]: (packet: Uint8Array) => void;
    [StreamEvent.Closed]: () => void;
};

/** Waits until the connection knows its routes, or {@link GATHER_MS}, and returns its description. */
async function gathered(pc: RTCPeerConnection): Promise<string> {
    if (pc.iceGatheringState !== "complete") {
        await new Promise<void>((resolve) => {
            const timer = setTimeout(done, GATHER_MS);
            function done(): void {
                clearTimeout(timer);
                pc.removeEventListener("icegatheringstatechange", check);
                resolve();
            }
            function check(): void {
                if (pc.iceGatheringState === "complete") done();
            }
            pc.addEventListener("icegatheringstatechange", check);
        });
    }
    const sdp = pc.localDescription?.sdp;
    if (!sdp || sdp.length > MAX_SDP_LENGTH) throw new Error("No usable connection description");
    return sdp;
}

/**
 * Asks the sender of a video description's codecs to start at {@link START_KBPS}. The player adds this to its answer,
 * which is what the host's sender reads its codec settings from.
 */
export function withStartBitrate(sdp: string): string {
    const lines = sdp.split("\r\n");
    const parameter = `x-google-start-bitrate=${START_KBPS}`;
    // The video section's codecs, and which of them have a parameters line.
    const codecs = new Set<string>();
    const withParameters = new Set<string>();
    let inVideo = false;
    for (const line of lines) {
        if (line.startsWith("m=")) inVideo = line.startsWith("m=video");
        if (!inVideo) continue;
        const codec = /^a=rtpmap:(\d+) (?:H264|VP8|VP9|AV1)\/90000/.exec(line);
        if (codec) codecs.add(codec[1]);
        const fmtp = /^a=fmtp:(\d+) /.exec(line);
        if (fmtp) withParameters.add(fmtp[1]);
    }
    const out: string[] = [];
    inVideo = false;
    for (const line of lines) {
        if (line.startsWith("m=")) inVideo = line.startsWith("m=video");
        const fmtp = inVideo && /^a=fmtp:(\d+) /.exec(line);
        if (fmtp && codecs.has(fmtp[1]) && !line.includes("x-google-start-bitrate=")) {
            out.push(`${line};${parameter}`);
            continue;
        }
        out.push(line);
        // A codec without parameters of its own gets a line for this one, after its name.
        const codec = inVideo && /^a=rtpmap:(\d+) /.exec(line);
        if (codec && codecs.has(codec[1]) && !withParameters.has(codec[1])) out.push(`a=fmtp:${codec[1]} ${parameter}`);
    }
    return out.join("\r\n");
}

/**
 * Asks the host's sender for the game sound in stereo, at a higher bitrate and in shorter packets than a voice: see
 * {@link SOUND_PARAMETERS}. Like the start bitrate, the player adds this to its answer.
 */
export function withGameSound(sdp: string): string {
    const lines = sdp.split("\r\n");
    const opus = new Set<string>();
    const withParameters = new Set<string>();
    let inAudio = false;
    for (const line of lines) {
        if (line.startsWith("m=")) inAudio = line.startsWith("m=audio");
        if (!inAudio) continue;
        const codec = /^a=rtpmap:(\d+) opus\/48000/i.exec(line);
        if (codec) opus.add(codec[1]);
        const fmtp = /^a=fmtp:(\d+) /.exec(line);
        if (fmtp) withParameters.add(fmtp[1]);
    }
    if (opus.size === 0) return sdp;
    // The parameters this sets replace any the line had, so none is named twice.
    const names = new Set(SOUND_PARAMETERS.split(";").map((pair) => pair.split("=")[0]));
    const out: string[] = [];
    inAudio = false;
    for (const line of lines) {
        if (line.startsWith("m=")) {
            // The packet length goes last in the sound's section, replacing any it had.
            if (inAudio) out.push(`a=ptime:${SOUND_PTIME}`);
            inAudio = line.startsWith("m=audio");
        }
        if (inAudio && line.startsWith("a=ptime:")) continue;
        const fmtp = inAudio && /^a=fmtp:(\d+) (.*)$/.exec(line);
        if (fmtp && opus.has(fmtp[1])) {
            const kept = fmtp[2].split(";").filter((pair) => pair && !names.has(pair.split("=")[0]));
            out.push(`a=fmtp:${fmtp[1]} ${[...kept, SOUND_PARAMETERS].join(";")}`);
            continue;
        }
        out.push(line);
        const codec = inAudio && /^a=rtpmap:(\d+) /.exec(line);
        if (codec && opus.has(codec[1]) && !withParameters.has(codec[1])) {
            out.push(`a=fmtp:${codec[1]} ${SOUND_PARAMETERS}`);
        }
    }
    if (inAudio) {
        // The description ends with an empty line, after the last section.
        const end = out.at(-1) === "" ? out.length - 1 : out.length;
        out.splice(end, 0, `a=ptime:${SOUND_PTIME}`);
    }
    return out.join("\r\n");
}

/** Puts the preferred codecs first, keeping the rest (retransmission and error correction among them). */
function preferCodecs(transceiver: RTCRtpTransceiver): void {
    const capabilities = RTCRtpSender.getCapabilities?.("video")?.codecs;
    if (!capabilities || !transceiver.setCodecPreferences) return;
    const rank = (codec: RTCRtpCodec): number => {
        const index = CODEC_ORDER.indexOf(codec.mimeType);
        return index < 0 ? CODEC_ORDER.length : index;
    };
    try {
        transceiver.setCodecPreferences([...capabilities].sort((a, b) => rank(a) - rank(b)));
    } catch (error) {
        logger.debug("Remote play: codec preferences not taken", error);
    }
}

/** What both ends share: the connection, its input channel and its end. */
abstract class DirectLink extends TypedEventEmitter<StreamEvent, Events> {
    protected channel: RTCDataChannel | null = null;
    private closed = false;
    private connectedOnce = false;
    private giveUpTimer?: ReturnType<typeof setTimeout>;

    protected constructor(protected readonly pc: RTCPeerConnection) {
        super();
        pc.addEventListener("connectionstatechange", this.onState);
    }

    private readonly onState = (): void => {
        const state = this.pc.connectionState;
        if (state === "closed") return this.close();
        if (state === "connected") {
            this.connectedOnce = true;
            clearTimeout(this.giveUpTimer);
            this.giveUpTimer = undefined;
        } else if (state === "failed" && this.giveUpTimer === undefined) {
            // A failed route can be replaced: the host restarts it. Until then, everything goes through the call.
            this.giveUpTimer = setTimeout(() => this.close(), GIVE_UP_MS);
        }
        this.emit(StreamEvent.Changed);
    };

    /** Whether the connection has worked at some point, so it is worth making again if it closes. */
    public get wasConnected(): boolean {
        return this.connectedOnce;
    }

    /** Whether the connection worked but lost its route, which a restart can find again. */
    public get lost(): boolean {
        const state = this.pc.connectionState;
        return !this.closed && this.connectedOnce && (state === "disconnected" || state === "failed");
    }

    protected useChannel(channel: RTCDataChannel): void {
        if (channel.label !== INPUT_LABEL || this.channel) return;
        this.channel = channel;
        channel.binaryType = "arraybuffer";
        channel.addEventListener("message", (event: MessageEvent) => {
            if (this.closed || !(event.data instanceof ArrayBuffer)) return;
            this.emit(StreamEvent.Packet, new Uint8Array(event.data));
        });
        channel.addEventListener("open", () => this.emit(StreamEvent.Changed));
        // The other end closing shows here at once; the connection itself would only notice much later.
        channel.addEventListener("close", () => this.close());
    }

    /** Whether packets can go straight to the other end now. */
    public get ready(): boolean {
        return !this.closed && this.pc.connectionState === "connected" && this.channel?.readyState === "open";
    }

    public get isClosed(): boolean {
        return this.closed;
    }

    /** Sends a packet straight to the other end. False if it could not go now; the caller sends it another way. */
    public send(packet: Uint8Array): boolean {
        const channel = this.channel;
        if (!this.ready || !channel || channel.bufferedAmount > MAX_QUEUED_BYTES) return false;
        try {
            channel.send(packet as Uint8Array<ArrayBuffer>);
            return true;
        } catch {
            return false;
        }
    }

    public close(): void {
        if (this.closed) return;
        this.closed = true;
        clearTimeout(this.giveUpTimer);
        this.pc.removeEventListener("connectionstatechange", this.onState);
        this.onClose();
        try {
            this.channel?.close();
            this.pc.close();
        } catch {
            // Already closed.
        }
        this.emit(StreamEvent.Closed);
        this.removeAllListeners();
    }

    protected onClose(): void {}
}

/**
 * The host's end: sends its shared screen to one player, and takes that player's input. The tracks are copies, so
 * tuning them for play leaves the call's share as it is, and closing this connection stops only the copies.
 */
export class HostStream extends DirectLink {
    /** The share's tracks being sent, by kind, and the tuned copies that go. */
    private readonly sent = new Map<string, { source: MediaStreamTrack; copy: MediaStreamTrack }>();
    /** The senders made for each kind of track, which keep their place when the tracks change. */
    private readonly senders = new Map<string, RTCRtpSender>();

    private constructor(pc: RTCPeerConnection) {
        super(pc);
        this.useChannel(pc.createDataChannel(INPUT_LABEL, { ordered: false, maxRetransmits: 0 }));
    }

    /** Copies the share's picture for play: smooth motion at the full frame rate. */
    private static async tunedPicture(source: MediaStreamTrack): Promise<MediaStreamTrack> {
        const video = source.clone();
        // Smooth motion over sharp detail: the encoder keeps the frame rate and gives up resolution first.
        video.contentHint = "motion";
        // The copy keeps the share's own frame rate cap, which the call may have set lower for watching.
        await video
            .applyConstraints({ ...video.getConstraints(), frameRate: { ideal: STREAM_FPS } })
            .catch((error) => logger.debug("Remote play: frame rate not raised", error));
        return video;
    }

    /**
     * Follows the share when it changes, say to another window or with its sound turned on or off: the new tracks go
     * over the same connection. False when they cannot without a new connection: sound added to one made without it.
     */
    public async useTracks(tracks: readonly MediaStreamTrack[]): Promise<boolean> {
        if (this.isClosed) return true;
        for (const kind of ["video", "audio"]) {
            const source = tracks.find((track) => track.kind === kind && track.readyState === "live");
            const current = this.sent.get(kind);
            if (current?.source === source) continue;
            const sender = this.senders.get(kind);
            if (!sender) {
                if (source) return false;
                continue;
            }
            const copy = source ? (kind === "video" ? await HostStream.tunedPicture(source) : source.clone()) : null;
            if (this.isClosed) {
                copy?.stop();
                return true;
            }
            try {
                await sender.replaceTrack(copy);
            } catch (error) {
                logger.warn("Remote play: could not follow the share", error);
                copy?.stop();
                return false;
            }
            current?.copy.stop();
            if (source && copy) this.sent.set(kind, { source, copy });
            else this.sent.delete(kind);
            if (kind === "video" && copy) await this.fitBitrate(sender, copy);
        }
        return true;
    }

    /** Makes the connection and the description to send to the player. */
    public static async offer(
        tracks: readonly MediaStreamTrack[],
        options: StreamOptions,
    ): Promise<{ stream: HostStream; sdp: string }> {
        const pc = (options.createPeer ?? defaultPeer)({ iceServers: options.iceServers, bundlePolicy: "max-bundle" });
        const live = (kind: string): MediaStreamTrack | undefined =>
            tracks.find((track) => track.kind === kind && track.readyState === "live");
        const stream = new HostStream(pc);
        const picture = live("video");
        // No sound without a picture: the connection is for playing, and the call still carries the share's sound.
        const sound = picture ? live("audio") : undefined;
        try {
            if (picture) {
                const video = await HostStream.tunedPicture(picture);
                stream.sent.set("video", { source: picture, copy: video });
                const { width = 1920, height = 1080 } = video.getSettings();
                const transceiver = pc.addTransceiver(video, {
                    direction: "sendonly",
                    sendEncodings: [
                        {
                            maxFramerate: STREAM_FPS,
                            maxBitrate: streamBitrate(width, height),
                            priority: "high",
                            networkPriority: "high",
                        },
                    ],
                });
                stream.senders.set("video", transceiver.sender);
                preferCodecs(transceiver);
            }
            if (sound) {
                const copy = sound.clone();
                stream.sent.set("audio", { source: sound, copy });
                // Without a shared stream, the player does not hold the picture back to line it up with the sound.
                const transceiver = pc.addTransceiver(copy, {
                    direction: "sendonly",
                    sendEncodings: [{ maxBitrate: SOUND_BITRATE, priority: "high", networkPriority: "high" }],
                });
                stream.senders.set("audio", transceiver.sender);
            }
            await pc.setLocalDescription(await pc.createOffer());
            await stream.keepFrameRate();
            return { stream, sdp: await gathered(pc) };
        } catch (error) {
            stream.close();
            throw error;
        }
    }

    /** Gives a new picture the bitrate its size needs. */
    private async fitBitrate(sender: RTCRtpSender, video: MediaStreamTrack): Promise<void> {
        const { width = 1920, height = 1080 } = video.getSettings();
        const parameters = sender.getParameters();
        if (!parameters.encodings?.[0]) return;
        parameters.encodings[0].maxBitrate = streamBitrate(width, height);
        await sender.setParameters(parameters).catch((error) => logger.debug("Remote play: bitrate not set", error));
    }

    /** Under pressure the encoder lowers resolution, never the frame rate: a choppy game is worse than a soft one. */
    private async keepFrameRate(): Promise<void> {
        for (const sender of this.pc.getSenders()) {
            if (sender.track?.kind !== "video") continue;
            const parameters = sender.getParameters();
            parameters.degradationPreference = "maintain-framerate";
            await sender.setParameters(parameters).catch((error) => {
                logger.debug("Remote play: frame rate preference not taken", error);
            });
        }
    }

    /**
     * Looks for a new network route after the old one dropped: returns the offer to send the player, flagged as a
     * restart, or null if the connection is closed. An offer still unanswered from an earlier try is withdrawn first.
     */
    public async restart(): Promise<string | null> {
        if (this.isClosed) return null;
        if (this.pc.signalingState === "have-local-offer") await this.pc.setLocalDescription({ type: "rollback" });
        if (this.isClosed || this.pc.signalingState !== "stable") return null;
        await this.pc.setLocalDescription(await this.pc.createOffer({ iceRestart: true }));
        await this.keepFrameRate();
        return this.isClosed ? null : gathered(this.pc);
    }

    /** Takes the player's answer. */
    public async accept(sdp: string): Promise<void> {
        if (this.isClosed || this.pc.signalingState !== "have-local-offer") return;
        await this.pc.setRemoteDescription({ type: "answer", sdp });
    }

    protected onClose(): void {
        for (const { copy } of this.sent.values()) copy.stop();
        this.sent.clear();
    }
}

/** The player's end: shows the host's game as soon as each frame is decoded, and sends input straight to it. */
export class GuestStream extends DirectLink {
    private readonly media = new MediaStream();
    private readonly soundMedia = new MediaStream();
    private statsTimer?: ReturnType<typeof setInterval>;
    private lastStats: StreamStats | null = null;
    private previous: { at: number; bytes: number } | null = null;

    private constructor(pc: RTCPeerConnection) {
        super(pc);
        pc.addEventListener("datachannel", (event: RTCDataChannelEvent) => this.useChannel(event.channel));
        pc.addEventListener("track", (event: RTCTrackEvent) => {
            const receiver = event.receiver;
            // No smoothing buffer: each frame is shown as soon as it is decoded.
            if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
            if ("playoutDelayHint" in receiver) (receiver as { playoutDelayHint: number | null }).playoutDelayHint = 0;
            (event.track.kind === "audio" ? this.soundMedia : this.media).addTrack(event.track);
            event.track.addEventListener("unmute", () => this.emit(StreamEvent.Changed));
            this.emit(StreamEvent.Changed);
        });
        this.statsTimer = setInterval(() => void this.readStats(), STATS_MS);
    }

    /** Takes the host's description and makes the answer to send back. */
    public static async answer(sdp: string, options: StreamOptions): Promise<{ stream: GuestStream; sdp: string }> {
        const pc = (options.createPeer ?? defaultPeer)({ iceServers: options.iceServers, bundlePolicy: "max-bundle" });
        const stream = new GuestStream(pc);
        try {
            await pc.setRemoteDescription({ type: "offer", sdp });
            await pc.setLocalDescription(await pc.createAnswer());
            return { stream, sdp: withGameSound(withStartBitrate(await gathered(pc))) };
        } catch (error) {
            stream.close();
            throw error;
        }
    }

    /** Takes the host's offer of a new route for this connection, and makes the answer to send back. */
    public async renegotiate(sdp: string): Promise<string> {
        if (this.isClosed) throw new Error("Connection closed");
        await this.pc.setRemoteDescription({ type: "offer", sdp });
        await this.pc.setLocalDescription(await this.pc.createAnswer());
        return withGameSound(withStartBitrate(await gathered(this.pc)));
    }

    /** The host's game, once its picture arrives; null before. */
    public get picture(): MediaStream | null {
        const live = this.media.getVideoTracks().some((track) => track.readyState === "live" && !track.muted);
        return live && this.pc.connectionState === "connected" ? this.media : null;
    }

    /** The host's game sound, while the connection is up and the host sends one; null otherwise. */
    public get sound(): MediaStream | null {
        const live = this.soundMedia.getAudioTracks().some((track) => track.readyState === "live");
        return live && this.pc.connectionState === "connected" ? this.soundMedia : null;
    }

    public get stats(): StreamStats | null {
        return this.lastStats;
    }

    private async readStats(): Promise<void> {
        if (this.isClosed || this.pc.connectionState !== "connected") return;
        let report: RTCStatsReport;
        try {
            report = await this.pc.getStats();
        } catch {
            return;
        }
        let fps: number | null = null;
        let decodeMs: number | null = null;
        let rttMs: number | null = null;
        let codec: string | null = null;
        let bytes: number | null = null;
        report.forEach((entry) => {
            if (entry.type === "inbound-rtp" && entry.kind === "video") {
                fps = entry.framesPerSecond ?? null;
                if (entry.framesDecoded) decodeMs = (entry.totalDecodeTime / entry.framesDecoded) * 1000;
                bytes = entry.bytesReceived ?? null;
                const mime = entry.codecId ? report.get(entry.codecId)?.mimeType : undefined;
                codec = typeof mime === "string" ? mime.replace(/^video\//, "") : null;
            }
            if (entry.type === "candidate-pair" && entry.nominated && entry.state === "succeeded") {
                if (typeof entry.currentRoundTripTime === "number") rttMs = entry.currentRoundTripTime * 1000;
            }
        });
        const at = performance.now();
        let kbps: number | null = null;
        if (bytes !== null && this.previous && at > this.previous.at) {
            kbps = ((bytes - this.previous.bytes) * 8) / (at - this.previous.at);
        }
        if (bytes !== null) this.previous = { at, bytes };
        if (this.isClosed) return;
        this.lastStats = { fps, rttMs, decodeMs, kbps, codec };
        this.emit(StreamEvent.Changed);
    }

    protected onClose(): void {
        clearInterval(this.statsTimer);
        for (const track of [...this.media.getTracks(), ...this.soundMedia.getTracks()]) track.stop();
    }
}
