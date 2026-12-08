/** How a direct game connection is doing, at either end, about once a second. Figures not known yet are null. */
export interface StreamStats {
    /** Frames sent, or shown, each second. */
    readonly fps: number | null;
    /** The network round trip between the two computers, in milliseconds. */
    readonly rttMs: number | null;
    /** The picture's bitrate, in kilobits a second. */
    readonly kbps: number | null;
    /** The codec in use, such as "H264". */
    readonly codec: string | null;
    /** The picture's size as sent, or received. */
    readonly width: number | null;
    readonly height: number | null;
    /** The player's end: average decoding time of a frame, in milliseconds. */
    readonly decodeMs: number | null;
    /** The host's end: average encoding time of a frame, in milliseconds. */
    readonly encodeMs: number | null;
    /** Packets of the picture lost on the way over the last second, in percent. */
    readonly lossPercent: number | null;
    /** The player's end: how long frames waited to be shown over the last second, in milliseconds. */
    readonly bufferMs: number | null;
    /** Whether the connection goes through a relay server rather than straight between the two computers. */
    readonly relayed: boolean | null;
    /** The host's end: what holds the picture's quality back now, if anything. */
    readonly limitedBy: "bandwidth" | "cpu" | null;
}

/** Before the first reading. */
export const NO_STATS: StreamStats = Object.freeze({
    fps: null,
    rttMs: null,
    kbps: null,
    codec: null,
    width: null,
    height: null,
    decodeMs: null,
    encodeMs: null,
    lossPercent: null,
    bufferMs: null,
    relayed: null,
    limitedBy: null,
});

/** Running totals from the last reading, to turn into rates. */
export interface StatsTotals {
    readonly at: number;
    readonly bytes: number;
    readonly packets: number;
    readonly lost: number;
    readonly bufferDelay: number;
    readonly bufferEmitted: number;
}

type Entry = Record<string, unknown>;

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/**
 * Reads a connection's statistics report for its picture: as sent at the host's end, as received at the player's.
 * Rates come from the difference with the last reading's totals, which this returns for the next one.
 */
export function readStreamStats(
    report: RTCStatsReport,
    end: "host" | "player",
    at: number,
    previous: StatsTotals | null,
): { stats: StreamStats; totals: StatsTotals | null } {
    let rtp: Entry | null = null;
    let remote: Entry | null = null;
    let pair: Entry | null = null;
    report.forEach((entry: Entry) => {
        if (entry.kind === "video" && entry.type === (end === "host" ? "outbound-rtp" : "inbound-rtp")) rtp = entry;
        if (end === "host" && entry.kind === "video" && entry.type === "remote-inbound-rtp") remote = entry;
        if (entry.type === "candidate-pair" && entry.nominated && entry.state === "succeeded") pair = entry;
    });
    const video = rtp as Entry | null;
    const sentTo = remote as Entry | null;
    const route = pair as Entry | null;

    const codecEntry =
        typeof video?.codecId === "string" ? (report.get(video.codecId) as Entry | undefined) : undefined;
    const mime = codecEntry?.mimeType;
    const frames = num(end === "host" ? video?.framesEncoded : video?.framesDecoded);
    const workTime = num(end === "host" ? video?.totalEncodeTime : video?.totalDecodeTime);
    const averageMs = frames && workTime !== null ? (workTime / frames) * 1000 : null;

    let relayed: boolean | null = null;
    if (route) {
        const local = report.get(route.localCandidateId as string) as Entry | undefined;
        const far = report.get(route.remoteCandidateId as string) as Entry | undefined;
        if (local || far) relayed = local?.candidateType === "relay" || far?.candidateType === "relay";
    }

    const totals: StatsTotals | null = video
        ? {
              at,
              bytes: num(end === "host" ? video.bytesSent : video.bytesReceived) ?? 0,
              packets: num(end === "host" ? video.packetsSent : video.packetsReceived) ?? 0,
              lost: num(video.packetsLost) ?? 0,
              bufferDelay: num(video.jitterBufferDelay) ?? 0,
              bufferEmitted: num(video.jitterBufferEmittedCount) ?? 0,
          }
        : null;
    const elapsed = totals && previous && totals.at > previous.at ? totals.at - previous.at : null;
    const kbps = totals && previous && elapsed ? ((totals.bytes - previous.bytes) * 8) / elapsed : null;

    let lossPercent: number | null = null;
    if (end === "host") {
        const fraction = num(sentTo?.fractionLost);
        lossPercent = fraction === null ? null : fraction * 100;
    } else if (totals && previous) {
        const lost = totals.lost - previous.lost;
        const arrived = totals.packets - previous.packets;
        lossPercent = lost + arrived > 0 ? (Math.max(0, lost) * 100) / (lost + arrived) : 0;
    }

    let bufferMs: number | null = null;
    if (end === "player" && totals && previous && totals.bufferEmitted > previous.bufferEmitted) {
        bufferMs =
            ((totals.bufferDelay - previous.bufferDelay) / (totals.bufferEmitted - previous.bufferEmitted)) * 1000;
    }

    const reason = video?.qualityLimitationReason;
    const rtt = num(route?.currentRoundTripTime);
    return {
        stats: {
            fps: num(video?.framesPerSecond),
            rttMs: rtt === null ? null : rtt * 1000,
            kbps,
            codec: typeof mime === "string" ? mime.replace(/^video\//, "") : null,
            width: num(video?.frameWidth),
            height: num(video?.frameHeight),
            decodeMs: end === "player" ? averageMs : null,
            encodeMs: end === "host" ? averageMs : null,
            lossPercent,
            bufferMs,
            relayed,
            limitedBy: reason === "bandwidth" || reason === "cpu" ? reason : null,
        },
        totals,
    };
}
