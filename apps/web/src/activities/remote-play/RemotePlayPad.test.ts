import { describe, expect, it } from "vitest";

import {
    NEUTRAL_PAD,
    PAD_STATE_BYTES,
    onlyLetsGo,
    PadButton,
    padStateFromGamepad,
    pressedControls,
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
    Array.from({ length: 18 }, (_, index) => ({
        pressed: indices.includes(index),
        value: values[index] ?? (indices.includes(index) ? 1 : 0),
    }));

describe("RemotePlayPad", () => {
    it("round-trips every field", () => {
        const state: PadState = {
            buttons: PadButton.A | PadButton.DpadLeft | PadButton.Guide | PadButton.Touchpad,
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

    it("rejects nonzero reserved bytes", () => {
        const view = new DataView(new ArrayBuffer(PAD_STATE_BYTES));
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
            PadButton.A | PadButton.Y | PadButton.LeftShoulder | PadButton.Start | PadButton.DpadUp | PadButton.Guide,
        );
        expect(state).toMatchObject({ lx: 32767, ly: 32767, rx: -16383, ry: -8192, lt: 0, rt: 128 });
    });

    it("includes the touchpad click after the host confirms DS4 support", () => {
        const pad = gamepad({ buttons: press([16, 17]) });
        expect(padStateFromGamepad(pad)?.buttons).toBe(PadButton.Guide);
        expect(padStateFromGamepad(pad, true)?.buttons).toBe(PadButton.Guide | PadButton.Touchpad);
    });

    it("never loses a digital trigger press", () => {
        const state = padStateFromGamepad(gamepad({ buttons: press([6], { 6: 0 }) }))!;
        expect(state.lt).toBe(255);
    });

    it("keeps how far an analog trigger is pulled once it counts as pressed", () => {
        const state = padStateFromGamepad(gamepad({ buttons: press([6, 7], { 6: 0.4, 7: 0.9 }) }))!;
        expect(state).toMatchObject({ lt: 102, rt: 230 });
    });

    it("clamps and sanitises axes", () => {
        const state = padStateFromGamepad(gamepad({ axes: [2, Number.NaN, -3, Number.POSITIVE_INFINITY] }))!;
        expect(state).toMatchObject({ lx: 32767, ly: 0, rx: -32767, ry: 0 });
    });

    it("ignores controllers without a known layout", () => {
        expect(padStateFromGamepad(gamepad({ mapping: "" }))).toBeNull();
        expect(padStateFromGamepad(gamepad({ connected: false }))).toBeNull();
    });

    it("tells a change that only lets go of controls from one that presses or pushes further", () => {
        const held = { ...NEUTRAL_PAD, buttons: PadButton.A | PadButton.B, lx: -20000, lt: 200 };
        expect(onlyLetsGo({ ...held, buttons: PadButton.B }, held)).toBe(true);
        expect(onlyLetsGo({ ...held, lx: -5000, lt: 10 }, held)).toBe(true);
        expect(onlyLetsGo(NEUTRAL_PAD, held)).toBe(true);
        expect(onlyLetsGo({ ...held, buttons: held.buttons | PadButton.X }, held)).toBe(false);
        expect(onlyLetsGo({ ...held, lx: -25000 }, held)).toBe(false);
        expect(onlyLetsGo({ ...held, lx: 5000 }, held)).toBe(false);
        expect(onlyLetsGo({ ...held, rt: 1 }, held)).toBe(false);
    });

    it("tells resting controllers from ones in use", () => {
        expect(pressedControls(NEUTRAL_PAD)).toBe(0);
        // A pushed stick is not a press.
        expect(pressedControls({ ...NEUTRAL_PAD, lx: 30000 })).toBe(0);
        expect(pressedControls({ ...NEUTRAL_PAD, buttons: PadButton.B })).toBe(PadButton.B);
        expect(pressedControls({ ...NEUTRAL_PAD, rt: 50 })).toBe(0);
        // Each trigger and button is told apart.
        const both = pressedControls({ ...NEUTRAL_PAD, buttons: PadButton.A, lt: 200, rt: 200 });
        expect(both & PadButton.A).toBeTruthy();
        expect(new Set([both, pressedControls({ ...NEUTRAL_PAD, buttons: PadButton.A, lt: 200 })]).size).toBe(2);
        expect(samePadState(NEUTRAL_PAD, { ...NEUTRAL_PAD })).toBe(true);
    });
});
