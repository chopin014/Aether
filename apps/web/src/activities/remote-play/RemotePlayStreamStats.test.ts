import { describe, expect, it } from "vitest";

import { readStreamStats, type StatsTotals } from "./RemotePlayStreamStats";

/** A statistics report made of these entries, by id. */
const reportOf = (...entries: Record<string, unknown>[]): RTCStatsReport =>
    new Map(entries.map((entry) => [entry.id as string, entry])) as unknown as RTCStatsReport;

const route = (localType: string, remoteType = "host"): Record<string, unknown>[] => [
    {
        id: "pair",
        type: "candidate-pair",
        nominated: true,
        state: "succeeded",
        currentRoundTripTime: 0.004,
        localCandidateId: "local",
        remoteCandidateId: "remote",
    },
    { id: "local", type: "local-candidate", candidateType: localType },
    { id: "remote", type: "remote-candidate", candidateType: remoteType },
];

describe("readStreamStats", () => {
    it("reads the player's picture: rates over the last second, the route and the wait to show", () => {
        const at = (n: number, extra: Record<string, unknown> = {}): RTCStatsReport =>
            reportOf(
                {
                    id: "in",
                    type: "inbound-rtp",
                    kind: "video",
                    codecId: "codec",
                    framesPerSecond: 59.8,
                    framesDecoded: 600 * n,
                    totalDecodeTime: 0.9 * n,
                    bytesReceived: 1_500_000 * n,
                    packetsReceived: 1000 * n,
                    packetsLost: 5 * n,
                    jitterBufferDelay: 3 * n,
                    jitterBufferEmittedCount: 600 * n,
                    frameWidth: 1920,
                    frameHeight: 1080,
                    ...extra,
                },
                { id: "codec", type: "codec", mimeType: "video/H264" },
                ...route("host"),
            );
        const first = readStreamStats(at(1), "player", 1000, null);
        expect(first.stats).toMatchObject({ kbps: null, lossPercent: null, bufferMs: null, fps: 59.8 });
        const { stats } = readStreamStats(at(2), "player", 2000, first.totals);
        expect(stats).toEqual({
            fps: 59.8,
            rttMs: 4,
            kbps: 12_000,
            codec: "H264",
            width: 1920,
            height: 1080,
            decodeMs: 1.5,
            encodeMs: null,
            lossPercent: (5 * 100) / 1005,
            bufferMs: 5,
            relayed: false,
            limitedBy: null,
        });
    });

    it("reads the host's picture: encoding, what the player lost, and what holds quality back", () => {
        const report = reportOf(
            {
                id: "out",
                type: "outbound-rtp",
                kind: "video",
                framesPerSecond: 60,
                framesEncoded: 100,
                totalEncodeTime: 0.25,
                bytesSent: 0,
                qualityLimitationReason: "bandwidth",
            },
            { id: "far", type: "remote-inbound-rtp", kind: "video", fractionLost: 0.02 },
            // A sound's figures are not the picture's.
            { id: "sound", type: "outbound-rtp", kind: "audio", bytesSent: 99 },
            ...route("relay"),
        );
        const { stats } = readStreamStats(report, "host", 0, null);
        expect(stats).toMatchObject({
            fps: 60,
            encodeMs: 2.5,
            decodeMs: null,
            lossPercent: 2,
            relayed: true,
            limitedBy: "bandwidth",
            bufferMs: null,
        });
    });

    it("knows nothing of a connection without a picture yet", () => {
        const { stats, totals } = readStreamStats(reportOf(), "player", 0, null as StatsTotals | null);
        expect(totals).toBeNull();
        expect(Object.values(stats).every((value) => value === null)).toBe(true);
    });
});
