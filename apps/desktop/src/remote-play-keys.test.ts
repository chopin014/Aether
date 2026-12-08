import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
    hostKeyCode,
    LINUX_KEY_CODES,
    makesStopKey,
    WIN_EXTENDED,
    WIN_VIRTUAL_KEY,
    WINDOWS_KEY_CODES,
} from "./remote-play-keys.js";

const native = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../native");

/** The numbers in a helper's DESK_KEYS list. */
function helperKeys(file: string): number[] {
    const source = readFileSync(path.join(native, file), "utf8");
    const list = /DESK_KEYS\[\] = \{([^}]*)\}/.exec(source)![1];
    return list
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => Number(entry))
        .sort((a, b) => a - b);
}

describe("remote play keys", () => {
    it("lets the helpers press exactly the keys the app sends", () => {
        expect(helperKeys("aether-pad.c")).toEqual(LINUX_KEY_CODES);
        expect(helperKeys("aether-pad-windows.c")).toEqual(WINDOWS_KEY_CODES);
    });

    it("never maps to power, sleep or wake", () => {
        for (const code of [116, 142, 143]) expect(LINUX_KEY_CODES).not.toContain(code);
        // Windows scan codes for power, sleep and wake (E0 5E, E0 5F, E0 63).
        for (const code of [0x5e, 0x5f, 0x63]) expect(WINDOWS_KEY_CODES).not.toContain(WIN_EXTENDED | code);
    });

    it("maps keys to each system's own codes", () => {
        expect(hostKeyCode(0x04, "linux")).toBe(30);
        expect(hostKeyCode(0x04, "win32")).toBe(0x1e);
        expect(hostKeyCode(0x4f, "win32")).toBe(WIN_EXTENDED | 0x4d);
        expect(hostKeyCode(0x48, "win32")).toBe(WIN_VIRTUAL_KEY | 0x13);
        expect(hostKeyCode(0xe3, "linux")).toBe(125);
        expect(hostKeyCode(0xa5, "linux")).toBeUndefined();
    });

    it("knows the stop key, from either hand's modifiers", () => {
        const held = (...usages: number[]): Set<number> => new Set(usages);
        expect(makesStopKey(held(0xe0, 0xe1, 0xe2), 0x29)).toBe(true);
        expect(makesStopKey(held(0xe4, 0xe5, 0xe6), 0x29)).toBe(true);
        expect(makesStopKey(held(0xe0, 0xe1), 0x29)).toBe(false);
        expect(makesStopKey(held(0xe0, 0xe1, 0xe2), 0x2a)).toBe(false);
    });
});
