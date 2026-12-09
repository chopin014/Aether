import { describe, expect, it } from "vitest";

import { SOUND_PARAMETERS, START_KBPS, streamBitrate, withGameSound, withStartBitrate } from "./RemotePlayStream";

describe("RemotePlayStream", () => {
    it("asks the host to start its picture at a usable bitrate, for video codecs only", () => {
        const sdp = [
            "v=0",
            "m=audio 9 UDP/TLS/RTP/SAVPF 111",
            "a=rtpmap:111 opus/48000/2",
            "a=fmtp:111 minptime=10",
            "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98",
            "a=rtpmap:96 VP8/90000",
            "a=rtpmap:97 rtx/90000",
            "a=fmtp:97 apt=96",
            "a=rtpmap:98 H264/90000",
            "a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1",
            "",
        ].join("\r\n");
        const start = `x-google-start-bitrate=${START_KBPS}`;
        expect(withStartBitrate(sdp).split("\r\n")).toEqual([
            "v=0",
            "m=audio 9 UDP/TLS/RTP/SAVPF 111",
            "a=rtpmap:111 opus/48000/2",
            "a=fmtp:111 minptime=10",
            "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98",
            "a=rtpmap:96 VP8/90000",
            `a=fmtp:96 ${start}`,
            "a=rtpmap:97 rtx/90000",
            "a=fmtp:97 apt=96",
            "a=rtpmap:98 H264/90000",
            `a=fmtp:98 level-asymmetry-allowed=1;packetization-mode=1;${start}`,
            "",
        ]);
        // Done once is enough.
        expect(withStartBitrate(withStartBitrate(sdp))).toBe(withStartBitrate(sdp));
    });

    it("asks the host for the game sound in stereo and short packets, for Opus only", () => {
        const sdp = [
            "v=0",
            "m=video 9 UDP/TLS/RTP/SAVPF 96",
            "a=rtpmap:96 VP8/90000",
            "m=audio 9 UDP/TLS/RTP/SAVPF 111 63 9",
            "c=IN IP4 0.0.0.0",
            "a=rtpmap:111 opus/48000/2",
            "a=fmtp:111 minptime=10;useinbandfec=1;stereo=0",
            "a=rtpmap:63 red/48000/2",
            "a=fmtp:63 111/111",
            "a=rtpmap:9 G722/8000",
            "a=ptime:20",
            "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
            "",
        ].join("\r\n");
        expect(withGameSound(sdp).split("\r\n")).toEqual([
            "v=0",
            "m=video 9 UDP/TLS/RTP/SAVPF 96",
            "a=rtpmap:96 VP8/90000",
            "m=audio 9 UDP/TLS/RTP/SAVPF 111 63 9",
            "c=IN IP4 0.0.0.0",
            "a=rtpmap:111 opus/48000/2",
            `a=fmtp:111 minptime=10;useinbandfec=1;${SOUND_PARAMETERS}`,
            "a=rtpmap:63 red/48000/2",
            "a=fmtp:63 111/111",
            "a=rtpmap:9 G722/8000",
            "a=ptime:10",
            "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
            "",
        ]);
        expect(withGameSound(withGameSound(sdp))).toBe(withGameSound(sdp));
    });

    it("gives Opus its settings even without a parameters line, and ends a last sound section right", () => {
        const sdp = ["v=0", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=rtpmap:111 opus/48000/2", ""].join("\r\n");
        expect(withGameSound(sdp).split("\r\n")).toEqual([
            "v=0",
            "m=audio 9 UDP/TLS/RTP/SAVPF 111",
            "a=rtpmap:111 opus/48000/2",
            `a=fmtp:111 ${SOUND_PARAMETERS}`,
            "a=ptime:10",
            "",
        ]);
    });

    it("leaves a description without sound alone", () => {
        const sdp = ["v=0", "m=video 9 UDP/TLS/RTP/SAVPF 96", "a=rtpmap:96 VP8/90000", ""].join("\r\n");
        expect(withGameSound(sdp)).toBe(sdp);
    });

    it("gives bigger pictures more bits, within bounds", () => {
        expect(streamBitrate(1920, 1080)).toBeGreaterThan(streamBitrate(1280, 720));
        expect(streamBitrate(320, 180)).toBe(4_000_000);
        expect(streamBitrate(7680, 4320)).toBe(40_000_000);
    });
});
