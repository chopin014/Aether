import type { RemotePlayPermissions } from "shared-types";

/**
 * A complete keyboard and mouse sample. It lists every held key and button so packet loss cannot leave one held.
 * The pointer may carry a picture position. Relative movement and wheel motion are running totals since control
 * began, so the host can recover missed input by subtracting the last totals it applied.
 */
export interface DeskState {
    /** Where the pointer is on the shared picture, in unsigned 16-bit fractions. */
    readonly absolute?: { x: number; y: number };
    /** The keys held, as a set of USB HID keyboard usages: bit `usage % 8` of byte `usage >> 3`. */
    readonly keys: Uint8Array;
    /** Bit set of {@link DeskButton}. */
    readonly buttons: number;
    /** Pointer movement so far, in the guest's pixels, wrapping as 32-bit integers. Right and down are positive. */
    readonly x: number;
    readonly y: number;
    /** Wheel turning so far, in 120ths of a notch, wrapping as 32-bit integers. Up and right are positive. */
    readonly wheel: number;
    readonly hwheel: number;
}

/** Mouse button bits. */
export const DeskButton = {
    Left: 0x01,
    Right: 0x02,
    Middle: 0x04,
    Back: 0x08,
    Forward: 0x10,
} as const;

const DESK_BUTTON_MASK = 0x1f;
export const DESK_KEY_BYTES = 32;
/** Bytes of an encoded {@link DeskState}. */
export const DESK_STATE_BYTES = 56;

/** Nothing held, nothing moved. */
export const NEUTRAL_DESK: DeskState = Object.freeze({
    keys: new Uint8Array(DESK_KEY_BYTES),
    buttons: 0,
    x: 0,
    y: 0,
    wheel: 0,
    hwheel: 0,
});

/** USB HID keyboard usages by `KeyboardEvent.code`. Keys missing here are not sent. */
const USAGES: Readonly<Record<string, number>> = (() => {
    const usages: Record<string, number> = {};
    for (let i = 0; i < 26; i++) usages[`Key${String.fromCharCode(65 + i)}`] = 0x04 + i;
    for (let i = 1; i <= 9; i++) usages[`Digit${i}`] = 0x1d + i;
    usages.Digit0 = 0x27;
    for (let i = 1; i <= 12; i++) usages[`F${i}`] = 0x39 + i;
    for (let i = 13; i <= 24; i++) usages[`F${i}`] = 0x68 + i - 13;
    for (let i = 1; i <= 9; i++) usages[`Numpad${i}`] = 0x58 + i;
    Object.assign(usages, {
        Enter: 0x28,
        Escape: 0x29,
        Backspace: 0x2a,
        Tab: 0x2b,
        Space: 0x2c,
        Minus: 0x2d,
        Equal: 0x2e,
        BracketLeft: 0x2f,
        BracketRight: 0x30,
        Backslash: 0x31,
        IntlHash: 0x32,
        Semicolon: 0x33,
        Quote: 0x34,
        Backquote: 0x35,
        Comma: 0x36,
        Period: 0x37,
        Slash: 0x38,
        CapsLock: 0x39,
        PrintScreen: 0x46,
        ScrollLock: 0x47,
        Pause: 0x48,
        Insert: 0x49,
        Home: 0x4a,
        PageUp: 0x4b,
        Delete: 0x4c,
        End: 0x4d,
        PageDown: 0x4e,
        ArrowRight: 0x4f,
        ArrowLeft: 0x50,
        ArrowDown: 0x51,
        ArrowUp: 0x52,
        NumLock: 0x53,
        NumpadDivide: 0x54,
        NumpadMultiply: 0x55,
        NumpadSubtract: 0x56,
        NumpadAdd: 0x57,
        NumpadEnter: 0x58,
        Numpad0: 0x62,
        NumpadDecimal: 0x63,
        IntlBackslash: 0x64,
        ContextMenu: 0x65,
        NumpadEqual: 0x67,
        AudioVolumeMute: 0x7f,
        AudioVolumeUp: 0x80,
        AudioVolumeDown: 0x81,
        NumpadComma: 0x85,
        IntlRo: 0x87,
        KanaMode: 0x88,
        IntlYen: 0x89,
        Convert: 0x8a,
        NonConvert: 0x8b,
        Lang1: 0x90,
        Lang2: 0x91,
        ControlLeft: 0xe0,
        ShiftLeft: 0xe1,
        AltLeft: 0xe2,
        MetaLeft: 0xe3,
        ControlRight: 0xe4,
        ShiftRight: 0xe5,
        AltRight: 0xe6,
        MetaRight: 0xe7,
    });
    return usages;
})();

/** The HID usage of a key, by its `KeyboardEvent.code`, or null for a key that is not sent. */
export function usageOfCode(code: string): number | null {
    return Object.hasOwn(USAGES, code) ? USAGES[code] : null;
}

/** The mouse button bit of a `MouseEvent.button`, or 0 for one that is not sent. */
export function buttonOfMouseButton(button: number): number {
    return [DeskButton.Left, DeskButton.Middle, DeskButton.Right, DeskButton.Back, DeskButton.Forward][button] ?? 0;
}

export function hasKey(keys: Uint8Array, usage: number): boolean {
    return (keys[usage >> 3] & (1 << (usage & 7))) !== 0;
}

/** A copy of `keys` with `usage` held or not. */
export function withKey(keys: Uint8Array, usage: number, held: boolean): Uint8Array {
    const next = keys.slice();
    if (held) next[usage >> 3] |= 1 << (usage & 7);
    else next[usage >> 3] &= ~(1 << (usage & 7));
    return next;
}

const noKeys = (keys: Uint8Array): boolean => keys.every((byte) => byte === 0);

/** Whether nothing is held: no key, no button. Movement does not count. */
export function isDeskResting(state: DeskState): boolean {
    return state.buttons === 0 && noKeys(state.keys);
}

/** Removes keys, buttons and movement the guest cannot use. */
export function permittedDesk(
    state: DeskState,
    { keyboard, mouse }: Pick<RemotePlayPermissions, "keyboard" | "mouse">,
): DeskState {
    return { ...(mouse ? state : NEUTRAL_DESK), keys: keyboard ? state.keys : NEUTRAL_DESK.keys };
}

/** Whether the states have the same absolute pointer position and mode. */
export function sameDeskPointer(a: DeskState, b: DeskState): boolean {
    return a.absolute?.x === b.absolute?.x && a.absolute?.y === b.absolute?.y;
}

export function sameDeskState(a: DeskState, b: DeskState): boolean {
    return (
        sameDeskPointer(a, b) &&
        a.buttons === b.buttons &&
        a.x === b.x &&
        a.y === b.y &&
        a.wheel === b.wheel &&
        a.hwheel === b.hwheel &&
        a.keys.every((byte, index) => byte === b.keys[index])
    );
}

/** Whether two states hold the same keys and buttons, wherever their totals are. */
export function sameHeld(a: DeskState, b: DeskState): boolean {
    return a.buttons === b.buttons && a.keys.every((byte, index) => byte === b.keys[index]);
}

/** Whether going from `from` to `state` only lets go: no key or button newly held, nothing moved. */
export function deskOnlyLetsGo(state: DeskState, from: DeskState): boolean {
    return (
        (!state.absolute || sameDeskPointer(state, from)) &&
        (state.buttons & ~from.buttons) === 0 &&
        state.x === from.x &&
        state.y === from.y &&
        state.wheel === from.wheel &&
        state.hwheel === from.hwheel &&
        state.keys.every((byte, index) => (byte & ~from.keys[index]) === 0)
    );
}

/** The state with every key and button let go, keeping the totals. */
export function releasedDesk(state: DeskState): DeskState {
    return { ...state, keys: new Uint8Array(DESK_KEY_BYTES), buttons: 0 };
}

/** Writes a state at `offset`: keys, buttons u8, a position flag, two reserved bytes, four i32 totals and two u16 coordinates. */
export function writeDeskState(view: DataView, offset: number, state: DeskState): void {
    for (let i = 0; i < DESK_KEY_BYTES; i++) view.setUint8(offset + i, state.keys[i] ?? 0);
    view.setUint8(offset + 32, state.buttons & DESK_BUTTON_MASK);
    view.setUint8(offset + 33, state.absolute ? 1 : 0);
    view.setUint16(offset + 34, 0, true);
    view.setInt32(offset + 36, state.x | 0, true);
    view.setInt32(offset + 40, state.y | 0, true);
    view.setInt32(offset + 44, state.wheel | 0, true);
    view.setInt32(offset + 48, state.hwheel | 0, true);
    view.setUint16(offset + 52, state.absolute?.x ?? 0, true);
    view.setUint16(offset + 54, state.absolute?.y ?? 0, true);
}

/** Reads a state written by {@link writeDeskState}, or null when it uses undefined bits. */
export function readDeskState(view: DataView, offset: number): DeskState | null {
    const buttons = view.getUint8(offset + 32);
    const absolute = view.getUint8(offset + 33);
    if ((buttons & ~DESK_BUTTON_MASK) !== 0 || absolute > 1 || view.getUint16(offset + 34, true)) {
        return null;
    }
    const keys = new Uint8Array(DESK_KEY_BYTES);
    for (let i = 0; i < DESK_KEY_BYTES; i++) keys[i] = view.getUint8(offset + i);
    return {
        keys,
        buttons,
        ...(absolute && { absolute: { x: view.getUint16(offset + 52, true), y: view.getUint16(offset + 54, true) } }),
        x: view.getInt32(offset + 36, true),
        y: view.getInt32(offset + 40, true),
        wheel: view.getInt32(offset + 44, true),
        hwheel: view.getInt32(offset + 48, true),
    };
}

/**
 * What the host's desktop app does with one applied state: hold exactly these keys and buttons, and move the pointer
 * and wheel by these amounts.
 */
export interface DeskFrame {
    readonly absolute?: DeskState["absolute"];
    readonly keys: Uint8Array;
    readonly buttons: number;
    readonly dx: number;
    readonly dy: number;
    readonly wheel: number;
    readonly hwheel: number;
}

/** Lets go of every key and button, moving nothing. */
export const RELEASE_FRAME: DeskFrame = Object.freeze({
    keys: new Uint8Array(DESK_KEY_BYTES),
    buttons: 0,
    dx: 0,
    dy: 0,
    wheel: 0,
    hwheel: 0,
});

/** Bytes of an encoded {@link DeskFrame}: keys, buttons, a position flag, four i16 amounts and two u16 coordinates. */
export const DESK_FRAME_BYTES = 46;

/** The most one frame moves the pointer or turns the wheel; anything larger was a clock jump or a bad total. */
export const MAX_FRAME_MOVE = 4096;
export const MAX_FRAME_WHEEL = 2400;

/** The difference between two running totals, allowing for wrapping. */
export function totalDelta(to: number, from: number): number {
    return (to - from) | 0;
}

const clamp = (value: number, limit: number): number => Math.max(-limit, Math.min(limit, value));

/** The frame that takes the host from the totals in `from` to `state`. */
export function deskFrame(state: DeskState, from: DeskState): DeskFrame {
    return {
        keys: state.keys,
        buttons: state.buttons,
        ...(state.absolute && { absolute: state.absolute }),
        dx: state.absolute ? 0 : clamp(totalDelta(state.x, from.x), MAX_FRAME_MOVE),
        dy: state.absolute ? 0 : clamp(totalDelta(state.y, from.y), MAX_FRAME_MOVE),
        wheel: clamp(totalDelta(state.wheel, from.wheel), MAX_FRAME_WHEEL),
        hwheel: clamp(totalDelta(state.hwheel, from.hwheel), MAX_FRAME_WHEEL),
    };
}

export function encodeDeskFrame(frame: DeskFrame): Uint8Array {
    const bytes = new Uint8Array(DESK_FRAME_BYTES);
    const view = new DataView(bytes.buffer);
    bytes.set(frame.keys.subarray(0, DESK_KEY_BYTES));
    view.setUint8(32, frame.buttons & DESK_BUTTON_MASK);
    view.setUint8(33, frame.absolute ? 1 : 0);
    view.setInt16(34, frame.dx, true);
    view.setInt16(36, frame.dy, true);
    view.setInt16(38, frame.wheel, true);
    view.setInt16(40, frame.hwheel, true);
    view.setUint16(42, frame.absolute?.x ?? 0, true);
    view.setUint16(44, frame.absolute?.y ?? 0, true);
    return bytes;
}
