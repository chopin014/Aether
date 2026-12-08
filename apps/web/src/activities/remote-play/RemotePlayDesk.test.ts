import { describe, expect, it } from "vitest";

import {
    buttonOfMouseButton,
    DESK_FRAME_BYTES,
    DESK_STATE_BYTES,
    DeskButton,
    deskFrame,
    deskOnlyLetsGo,
    encodeDeskFrame,
    hasKey,
    isDeskResting,
    MAX_FRAME_MOVE,
    NEUTRAL_DESK,
    readDeskState,
    releasedDesk,
    sameDeskState,
    sameHeld,
    usageOfCode,
    withKey,
    writeDeskState,
    type DeskState,
} from "./RemotePlayDesk";

const holding = (codes: string[], buttons = 0, totals: Partial<DeskState> = {}): DeskState => ({
    ...NEUTRAL_DESK,
    keys: codes.reduce((keys, code) => withKey(keys, usageOfCode(code)!, true), NEUTRAL_DESK.keys),
    buttons,
    ...totals,
});

describe("RemotePlayDesk", () => {
    it("names keys by their HID usage, wherever the layout puts the letters", () => {
        expect(usageOfCode("KeyA")).toBe(0x04);
        expect(usageOfCode("KeyZ")).toBe(0x1d);
        expect(usageOfCode("Digit1")).toBe(0x1e);
        expect(usageOfCode("Digit0")).toBe(0x27);
        expect(usageOfCode("Escape")).toBe(0x29);
        expect(usageOfCode("F12")).toBe(0x45);
        expect(usageOfCode("F13")).toBe(0x68);
        expect(usageOfCode("Numpad1")).toBe(0x59);
        expect(usageOfCode("Numpad0")).toBe(0x62);
        expect(usageOfCode("ControlLeft")).toBe(0xe0);
        expect(usageOfCode("MetaRight")).toBe(0xe7);
        expect(usageOfCode("Fn")).toBeNull();
        expect(usageOfCode("toString")).toBeNull();
        expect(usageOfCode("")).toBeNull();
    });

    it("maps mouse buttons, and ignores others", () => {
        expect(buttonOfMouseButton(0)).toBe(DeskButton.Left);
        expect(buttonOfMouseButton(1)).toBe(DeskButton.Middle);
        expect(buttonOfMouseButton(2)).toBe(DeskButton.Right);
        expect(buttonOfMouseButton(3)).toBe(DeskButton.Back);
        expect(buttonOfMouseButton(4)).toBe(DeskButton.Forward);
        expect(buttonOfMouseButton(5)).toBe(0);
    });

    it("holds and lets go of keys without changing the state it came from", () => {
        const a = withKey(NEUTRAL_DESK.keys, 0x04, true);
        expect(hasKey(a, 0x04)).toBe(true);
        expect(hasKey(NEUTRAL_DESK.keys, 0x04)).toBe(false);
        expect(hasKey(withKey(a, 0x04, false), 0x04)).toBe(false);
        expect(hasKey(withKey(a, 0xe7, true), 0xe7)).toBe(true);
    });

    it("tells resting, letting go and held keys apart", () => {
        const w = holding(["KeyW"]);
        const wShift = holding(["KeyW", "ShiftLeft"], DeskButton.Left);
        expect(isDeskResting(NEUTRAL_DESK)).toBe(true);
        expect(isDeskResting(holding([], 0, { x: 50 }))).toBe(true);
        expect(isDeskResting(w)).toBe(false);
        expect(deskOnlyLetsGo(w, wShift)).toBe(true);
        expect(deskOnlyLetsGo(wShift, w)).toBe(false);
        // Moving is not letting go.
        expect(deskOnlyLetsGo({ ...w, x: 1 }, w)).toBe(false);
        expect(sameHeld({ ...w, x: 9 }, w)).toBe(true);
        expect(sameDeskState({ ...w, x: 9 }, w)).toBe(false);
        expect(releasedDesk({ ...wShift, y: 4 })).toEqual({ ...NEUTRAL_DESK, y: 4 });
    });

    it("round-trips a state, totals wrapping, and refuses undefined bits", () => {
        const state = holding(["KeyQ", "AltRight"], DeskButton.Right | DeskButton.Forward, {
            x: -2147483648,
            y: 2147483647,
            wheel: -360,
            hwheel: 120,
        });
        const view = new DataView(new ArrayBuffer(DESK_STATE_BYTES + 4));
        writeAt(view, state);
        expect(readDeskState(view, 4)).toEqual(state);
        view.setUint8(4 + 32, 0x40);
        expect(readDeskState(view, 4)).toBeNull();
        writeAt(view, state);
        view.setUint8(4 + 34, 1);
        expect(readDeskState(view, 4)).toBeNull();
    });

    it("preserves absolute coordinates, including zero and the far edge, without replaying relative motion", () => {
        const absolute = { x: 0, y: 65535 };
        const state = holding([], DeskButton.Left, { x: 120, y: -10, absolute });
        const view = new DataView(new ArrayBuffer(DESK_STATE_BYTES + 4));
        writeAt(view, state);
        expect(readDeskState(view, 4)).toEqual(state);
        expect(sameDeskState(state, { ...state, absolute: { x: 1, y: 65535 } })).toBe(false);
        expect(deskOnlyLetsGo(state, { ...state, absolute: undefined })).toBe(false);
        expect(deskOnlyLetsGo({ ...state, buttons: 0, absolute: undefined }, state)).toBe(true);
        const frame = deskFrame(state, NEUTRAL_DESK);
        expect(frame).toMatchObject({ absolute, dx: 0, dy: 0 });
        expect(encodeDeskFrame(frame).subarray(42)).toEqual(Uint8Array.of(0, 0, 255, 255));
        view.setUint8(4 + 33, 2);
        expect(readDeskState(view, 4)).toBeNull();
    });

    it("moves by the difference of the totals, across wrapping, within limits", () => {
        const from = holding([], 0, { x: 2147483640, y: 10, wheel: 0 });
        const to = holding(["KeyE"], DeskButton.Left, { x: -2147483646, y: 7, wheel: 240 });
        const frame = deskFrame(to, from);
        expect(frame).toMatchObject({ buttons: DeskButton.Left, dx: 10, dy: -3, wheel: 240, hwheel: 0 });
        expect(hasKey(frame.keys, 0x08)).toBe(true);
        expect(deskFrame(holding([], 0, { x: 100_000 }), NEUTRAL_DESK).dx).toBe(MAX_FRAME_MOVE);
        const bytes = encodeDeskFrame(frame);
        expect(bytes.byteLength).toBe(DESK_FRAME_BYTES);
        const view = new DataView(bytes.buffer);
        expect(bytes[1]).toBe(1 << 0);
        expect(bytes[32]).toBe(DeskButton.Left);
        expect([view.getInt16(34, true), view.getInt16(36, true), view.getInt16(38, true)]).toEqual([10, -3, 240]);
    });
});

function writeAt(view: DataView, state: DeskState): void {
    writeDeskState(view, 4, state);
}
