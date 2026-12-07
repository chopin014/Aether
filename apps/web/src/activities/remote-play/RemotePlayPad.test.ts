/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
    isPadActive,
    NEUTRAL_PAD,
    PAD_STATE_BYTES,
    PadButton,
    padStateFromGamepad,
    readPadState,
    samePadState,
    writePadState,
    type GamepadLike,
    type PadState,
} from "./RemotePlayPad";

const gamepad = (patch: Partial<GamepadLike> = {}): GamepadLike => ({
    mapping: "standard",
    connected: true,
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
    axes: [0, 0, 0, 0],
    ...patch,
});

const press = (indices: number[], values: Record<number, number> = {}): GamepadLike["buttons"] =>
    Array.from({ length: 17 }, (_, index) => ({
        pressed: indices.includes(index),
        value: values[index] ?? (indices.includes(index) ? 1 : 0),
    }));

describe("RemotePlayPad", () => {
    it("round-trips every field", () => {
        const state: PadState = {
            buttons: PadButton.A | PadButton.DpadLeft | PadButton.Guide,
            lx: -32768,
            ly: 32767,
            rx: 123,
            ry: -456,
            lt: 255,
            rt: 7,
        };
        const view = new DataView(new ArrayBuffer(PAD_STATE_BYTES + 3));
        writePadState(view, 3, state);
        expect(readPadState(view, 3)).toEqual(state);
    });

    it("rejects undefined buttons and reserved bytes", () => {
        const view = new DataView(new ArrayBuffer(PAD_STATE_BYTES));
        writePadState(view, 0, NEUTRAL_PAD);
        view.setUint16(0, 0x0800, true);
        expect(readPadState(view, 0)).toBeNull();
        writePadState(view, 0, NEUTRAL_PAD);
        view.setUint8(13, 1);
        expect(readPadState(view, 0)).toBeNull();
    });

    it("maps the standard layout to XInput, with up positive", () => {
        const state = padStateFromGamepad(
            gamepad({
                buttons: press([0, 3, 4, 9, 12, 16], { 7: 0.5 }),
                axes: [1, -1, -0.5, 0.25],
            }),
        )!;
        expect(state.buttons).toBe(
            PadButton.A |
                PadButton.Y |
                PadButton.LeftShoulder |
                PadButton.Start |
                PadButton.DpadUp |
                PadButton.Guide,
        );
        expect(state).toMatchObject({ lx: 32767, ly: 32767, rx: -16383, ry: -8192, lt: 0, rt: 128 });
    });

    it("never loses a digital trigger press", () => {
        const state = padStateFromGamepad(gamepad({ buttons: press([6], { 6: 0 }) }))!;
        expect(state.lt).toBe(255);
    });

    it("clamps and sanitises axes", () => {
        const state = padStateFromGamepad(gamepad({ axes: [2, Number.NaN, -3, Number.POSITIVE_INFINITY] }))!;
        expect(state).toMatchObject({ lx: 32767, ly: 0, rx: -32767, ry: 0 });
    });

    it("ignores controllers without a known layout", () => {
        expect(padStateFromGamepad(gamepad({ mapping: "" }))).toBeNull();
        expect(padStateFromGamepad(gamepad({ connected: false }))).toBeNull();
    });

    it("tells resting controllers from ones in use", () => {
        expect(isPadActive(NEUTRAL_PAD)).toBe(false);
        expect(isPadActive({ ...NEUTRAL_PAD, lx: 3000 })).toBe(false);
        expect(isPadActive({ ...NEUTRAL_PAD, lx: 30000 })).toBe(true);
        expect(isPadActive({ ...NEUTRAL_PAD, buttons: PadButton.B })).toBe(true);
        expect(isPadActive({ ...NEUTRAL_PAD, rt: 200 })).toBe(true);
        expect(samePadState(NEUTRAL_PAD, { ...NEUTRAL_PAD })).toBe(true);
    });
});
