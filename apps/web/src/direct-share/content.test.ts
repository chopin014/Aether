import { describe, expect, it } from "vitest";

import {
    DIRECT_SHARE_CONTENT_KEY,
    DIRECT_SHARE_MSGTYPE,
    type DirectShareInfo,
    makeDirectShareContent,
    parseDirectShare,
    plainSize,
} from "./content";
import { stunUrlOf } from "./iceServers";

const info: DirectShareInfo = {
    v: 1,
    id: "share1",
    name: "ModPack",
    kind: "folder",
    size: 1_200_000_000,
    files: 312,
    manifest: "q".repeat(43) + "=",
    device_id: "DEVICE",
};

/** 16 by 9 pixels of one colour. */
const FRAME = "UklGRh4AAABXRUJQVlA4TBEAAAAvDwACAAdQlCIXpf+BiOh/AAA=";

describe("direct share content", () => {
    it("round-trips and tells other clients what it is", () => {
        const content = makeDirectShareContent(info);
        expect(content.msgtype).toBe(DIRECT_SHARE_MSGTYPE);
        expect(content.body).toContain("ModPack (1.2 GB)");
        expect(content.body).toContain("Open Aether to download it");
        expect(parseDirectShare(content)).toEqual({ ...info, mimetype: undefined });
    });

    it("refuses malformed shares", () => {
        const content = makeDirectShareContent(info);
        const broken = (change: Partial<DirectShareInfo> & Record<string, unknown>): unknown =>
            parseDirectShare({ ...content, [DIRECT_SHARE_CONTENT_KEY]: { ...info, ...change } });
        expect(broken({ size: -1 })).toBeNull();
        expect(broken({ files: 0 })).toBeNull();
        expect(broken({ kind: "file" })).toBeNull();
        expect(broken({ manifest: "short" })).toBeNull();
        expect(broken({ v: 2 as 1 })).toBeNull();
        expect(parseDirectShare({ msgtype: "m.text", body: "hi" })).toBeNull();
    });

    it("keeps the hint of a video only when it is what it should be", () => {
        const clip: DirectShareInfo = { ...info, kind: "file", files: 1 };
        const preview = { image: FRAME, width: 1920, height: 1080, duration: 72.5 };
        const previewOf = (change: Record<string, unknown>, base = clip): unknown => {
            const content = makeDirectShareContent({ ...base, preview: { ...preview, ...change } as never });
            // Whatever it holds, the files can still be downloaded.
            const parsed = parseDirectShare(content);
            expect(parsed).not.toBeNull();
            return parsed!.preview;
        };
        expect(previewOf({})).toEqual(preview);
        expect(previewOf({ duration: "long" })).toEqual({ image: FRAME, width: 1920, height: 1080 });
        expect(previewOf({}, info)).toBeUndefined();
        expect(previewOf({ image: 'x"onerror="' })).toBeUndefined();
        expect(previewOf({ image: FRAME.padEnd(5000, "A") })).toBeUndefined();
        // Small to send, but 8192 pixels a side to draw.
        expect(previewOf({ image: "UklGRj4KAABXRUJQVlA4TDIKAAAv/9//BwdQlCIXpf9BExIk" })).toBeUndefined();
        expect(previewOf({ width: 0 })).toBeUndefined();
        expect(previewOf({ height: -5 })).toBeUndefined();
    });

    it("writes sizes for people", () => {
        expect(plainSize(512)).toBe("512 bytes");
        expect(plainSize(9_500_000)).toBe("9.5 MB");
        expect(plainSize(250_000_000)).toBe("250 MB");
    });
});

describe("stunUrlOf", () => {
    it("asks a TURN server for STUN only", () => {
        expect(stunUrlOf("turn:turn.example.org:3478?transport=udp")).toBe("stun:turn.example.org:3478");
        expect(stunUrlOf("turns:turn.example.org:443?transport=tcp")).toBe("stun:turn.example.org:443");
        expect(stunUrlOf("stun:stun.example.org")).toBe("stun:stun.example.org");
        expect(stunUrlOf("https://nope")).toBeNull();
    });
});
