import { describe, expect, it } from "vitest";

import { START_KBPS, streamBitrate, withStartBitrate } from "./RemotePlayStream";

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

    it("gives bigger pictures more bits, within bounds", () => {
        expect(streamBitrate(1920, 1080)).toBeGreaterThan(streamBitrate(1280, 720));
        expect(streamBitrate(320, 180)).toBe(4_000_000);
        expect(streamBitrate(7680, 4320)).toBe(40_000_000);
    });
});
