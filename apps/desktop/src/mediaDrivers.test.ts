/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installMediaDrivers, mediaDriverDirectory } from "./mediaDrivers.js";

describe("media drivers", () => {
    let base: string;
    let source: string;
    let root: string;

    beforeEach(() => {
        base = mkdtempSync(path.join(tmpdir(), "aether-media-drivers-"));
        source = path.join(base, "mount", "nvenc");
        root = path.join(base, "data", "media-drivers");
        mkdirSync(source, { recursive: true });
        writeFileSync(path.join(source, "aether_nvenc_drv_video.so"), "bridge");
        writeFileSync(path.join(source, "nvidia_nvenc_drv_video.so"), "nvidia");
    });

    afterEach(() => {
        rmSync(base, { recursive: true, force: true });
    });

    it("names a folder per app version", () => {
        expect(mediaDriverDirectory("/data/media-drivers", "0.1.19")).toBe("/data/media-drivers/0.1.19");
        expect(mediaDriverDirectory("/data/media-drivers", "../x")).toBe("/data/media-drivers/.._x");
    });

    it("copies the drivers out of the mount, side by side, and drops other versions' copies", () => {
        const old = mediaDriverDirectory(root, "0.1.18");
        mkdirSync(old, { recursive: true });
        writeFileSync(path.join(old, "aether_nvenc_drv_video.so"), "old");
        const target = mediaDriverDirectory(root, "0.1.19");

        installMediaDrivers(source, target);

        expect(readdirSync(target).sort()).toEqual(["aether_nvenc_drv_video.so", "nvidia_nvenc_drv_video.so"]);
        expect(readFileSync(path.join(target, "aether_nvenc_drv_video.so"), "utf8")).toBe("bridge");
        expect(existsSync(old)).toBe(false);
    });

    it("replaces a copy that differs and keeps one that matches", () => {
        const target = mediaDriverDirectory(root, "0.1.19");
        installMediaDrivers(source, target);
        writeFileSync(path.join(source, "aether_nvenc_drv_video.so"), "bridge v2");

        installMediaDrivers(source, target);

        expect(readFileSync(path.join(target, "aether_nvenc_drv_video.so"), "utf8")).toBe("bridge v2");
        expect(readFileSync(path.join(target, "nvidia_nvenc_drv_video.so"), "utf8")).toBe("nvidia");
        expect(readdirSync(target).some((name) => name.endsWith(".tmp"))).toBe(false);
    });
});
