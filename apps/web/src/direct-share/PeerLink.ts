/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { decodeFrame, encodeFrame, FRAME_HEADER, type Frame, MAX_FRAME_DATA } from "./wire";

/** How long ICE candidates are gathered before an offer or answer is sent with what was found. */
const GATHER_TIMEOUT_MS = 2_500;
/** How long a connection may take to open once both sides have each other's description. */
const CONNECT_TIMEOUT_MS = 25_000;
/** How long a dropped connection may take to come back on its own, such as after a short Wi-Fi blip. */
const RECONNECT_GRACE_MS = 8_000;
/** A round trip this short, in seconds, only happens between computers on the same local network. */
const LOCAL_NETWORK_RTT_S = 0.01;

/**
 * Why a link closed:
 * - unreachable: it never opened; the two computers could not reach each other directly.
 * - lost: it was open, then the network dropped it.
 * - closed: one side closed it.
 */
export type PeerLinkCloseReason = "unreachable" | "lost" | "closed";

export interface PeerLinkHandlers {
    onOpen?: () => void;
    onFrame?: (frame: Frame) => void;
    onClose?: (reason: PeerLinkCloseReason) => void;
}

/**
 * A direct connection to another person's Aether: one WebRTC data channel carrying {@link Frame}s. The two sides
 * exchange their session descriptions through encrypted Matrix to-device messages, which also authenticates the
 * connection: its DTLS fingerprints are in those descriptions, so the homeserver cannot stand in the middle.
 */
export class PeerLink {
    private readonly pc: RTCPeerConnection;
    private readonly channel: RTCDataChannel;
    private connectTimer: ReturnType<typeof setTimeout> | undefined;
    private graceTimer: ReturnType<typeof setTimeout> | undefined;
    private opened = false;
    private closedWith: PeerLinkCloseReason | undefined;
    private drainWaiters: Array<() => void> = [];
    public handlers: PeerLinkHandlers = {};

    public constructor(iceServers: RTCIceServer[]) {
        this.pc = new RTCPeerConnection({ iceServers });
        // Negotiated with a fixed id, so the channel exists on both sides without waiting for one to announce it.
        this.channel = this.pc.createDataChannel("aether-direct-share", { negotiated: true, id: 0, ordered: true });
        this.channel.binaryType = "arraybuffer";
        this.channel.bufferedAmountLowThreshold = 256 * 1024;
        this.channel.onopen = (): void => {
            this.opened = true;
            clearTimeout(this.connectTimer);
            this.handlers.onOpen?.();
        };
        this.channel.onclose = (): void => this.close(this.opened ? "lost" : "unreachable");
        this.channel.onmessage = (event: MessageEvent): void => {
            if (!(event.data instanceof ArrayBuffer)) return;
            const frame = decodeFrame(event.data);
            if (frame) this.handlers.onFrame?.(frame);
        };
        this.channel.onbufferedamountlow = (): void => this.wakeDrainWaiters();
        this.pc.onconnectionstatechange = (): void => {
            switch (this.pc.connectionState) {
                case "failed":
                    this.close(this.opened ? "lost" : "unreachable");
                    break;
                case "disconnected":
                    // Often comes back by itself; give it a moment before giving up on it.
                    clearTimeout(this.graceTimer);
                    this.graceTimer = setTimeout(() => {
                        if (this.pc.connectionState !== "connected") this.close("lost");
                    }, RECONNECT_GRACE_MS);
                    break;
                case "connected":
                    clearTimeout(this.graceTimer);
                    break;
            }
        };
    }

    private wakeDrainWaiters(): void {
        const waiters = this.drainWaiters;
        this.drainWaiters = [];
        for (const wake of waiters) wake();
    }

    /** Waits until ICE gathering finishes, or {@link GATHER_TIMEOUT_MS}, so one message carries every candidate. */
    private gathered(): Promise<void> {
        if (this.pc.iceGatheringState === "complete") return Promise.resolve();
        return new Promise((resolve) => {
            const timer = setTimeout(done, GATHER_TIMEOUT_MS);
            const pc = this.pc;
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

    private startConnectTimer(): void {
        clearTimeout(this.connectTimer);
        this.connectTimer = setTimeout(() => {
            if (!this.opened) this.close("unreachable");
        }, CONNECT_TIMEOUT_MS);
    }

    /** The offer to send to the other side, with all the candidates found. */
    public async createOffer(): Promise<string> {
        await this.pc.setLocalDescription(await this.pc.createOffer());
        await this.gathered();
        return this.pc.localDescription!.sdp;
    }

    /** Takes the other side's offer and returns the answer to send back. */
    public async acceptOffer(sdp: string): Promise<string> {
        await this.pc.setRemoteDescription({ type: "offer", sdp });
        await this.pc.setLocalDescription(await this.pc.createAnswer());
        await this.gathered();
        this.startConnectTimer();
        return this.pc.localDescription!.sdp;
    }

    public async acceptAnswer(sdp: string): Promise<void> {
        await this.pc.setRemoteDescription({ type: "answer", sdp });
        this.startConnectTimer();
    }

    public get isOpen(): boolean {
        return this.opened && this.closedWith === undefined && this.channel.readyState === "open";
    }

    public get isClosed(): boolean {
        return this.closedWith !== undefined;
    }

    /** Bytes queued to send. */
    /**
     * The most piece data one frame may carry: as much as the other side accepts in one message, up to 256 KiB, as
     * bigger messages move noticeably faster.
     */
    public get maxFrameData(): number {
        const accepted = this.pc.sctp?.maxMessageSize;
        const size = accepted && Number.isFinite(accepted) ? Math.min(accepted, 256 * 1024) : 64 * 1024;
        return Math.max(size - FRAME_HEADER, MAX_FRAME_DATA);
    }

    public get bufferedAmount(): number {
        return this.channel.readyState === "open" ? this.channel.bufferedAmount : 0;
    }

    /** Sends a frame; does nothing once closed. */
    public send(frame: Frame): void {
        if (!this.isOpen) return;
        try {
            this.channel.send(encodeFrame(frame) as Uint8Array<ArrayBuffer>);
        } catch {
            // The channel closed between the check and the send; its close handler reports it.
        }
    }

    /** Waits until at most `threshold` bytes are queued to send, or the link closes. */
    public waitForDrain(threshold: number): Promise<void> {
        if (!this.isOpen || this.channel.bufferedAmount <= threshold) return Promise.resolve();
        this.channel.bufferedAmountLowThreshold = threshold;
        return new Promise((resolve) => this.drainWaiters.push(resolve));
    }

    /**
     * Whether the connection goes straight across the local network (both ends' chosen addresses are local ones),
     * as between two computers at home.
     */
    public async isLocalNetwork(): Promise<boolean> {
        try {
            const stats = await this.pc.getStats();
            let pair: RTCIceCandidatePairStats | undefined;
            stats.forEach((report) => {
                if (report.type === "transport" && report.selectedCandidatePairId) {
                    pair = stats.get(report.selectedCandidatePairId);
                }
            });
            if (!pair) return false;
            const local = stats.get(pair.localCandidateId);
            const remote = stats.get(pair.remoteCandidateId);
            if (local?.candidateType !== "host") return false;
            if (remote?.candidateType === "host") return true;
            // A peer-reflexive address is one the other side was first seen from, which happens on a local network
            // as well as across the internet; only a local network answers this fast.
            const rtt = pair.currentRoundTripTime;
            return remote?.candidateType === "prflx" && rtt !== undefined && rtt < LOCAL_NETWORK_RTT_S;
        } catch {
            return false;
        }
    }

    public close(reason: PeerLinkCloseReason = "closed"): void {
        if (this.closedWith !== undefined) return;
        this.closedWith = reason;
        clearTimeout(this.connectTimer);
        clearTimeout(this.graceTimer);
        this.wakeDrainWaiters();
        this.channel.onclose = null;
        this.channel.onmessage = null;
        this.pc.onconnectionstatechange = null;
        try {
            this.channel.close();
            this.pc.close();
        } catch {
            // Already closed.
        }
        this.handlers.onClose?.(reason);
    }
}
