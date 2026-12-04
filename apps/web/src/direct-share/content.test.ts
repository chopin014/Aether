/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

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
