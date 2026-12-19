/**
 * One controller's complete state, in the layout of an Xbox controller (XInput), which every platform's virtual
 * controller and every game understands. A state is absolute: applying the newest one is always correct, so a lost
 * or late packet never leaves a button half pressed.
 */
export interface PadState {
    /** Bit set of {@link PadButton}. */
    readonly buttons: number;
    /** Left stick, -32768 (left) to 32767 (right). */
    readonly lx: number;
    /** Left stick, -32768 (down) to 32767 (up). Up is positive, as XInput reports it. */
    readonly ly: number;
    readonly rx: number;
    readonly ry: number;
    /** Left trigger, 0 (released) to 255 (fully pressed). */
    readonly lt: number;
    readonly rt: number;
}

/** Button bits, as XInput numbers them. */
export const PadButton = {
    DpadUp: 0x0001,
    DpadDown: 0x0002,
    DpadLeft: 0x0004,
    DpadRight: 0x0008,
    Start: 0x0010,
    Back: 0x0020,
    LeftStick: 0x0040,
    RightStick: 0x0080,
    LeftShoulder: 0x0100,
    RightShoulder: 0x0200,
    Guide: 0x0400,
    Touchpad: 0x0800,
    A: 0x1000,
    B: 0x2000,
    X: 0x4000,
    Y: 0x8000,
} as const;

/** Every defined button bit; others are rejected on receipt. */
export const PAD_BUTTON_MASK = Object.values(PadButton).reduce((mask, bit) => mask | bit, 0);

/** Nothing pressed, sticks centred. */
export const NEUTRAL_PAD: PadState = Object.freeze({ buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 });

/** Bytes of an encoded {@link PadState}. */
export const PAD_STATE_BYTES = 14;

/** Whether two states would drive a controller identically. */
export function samePadState(a: PadState, b: PadState): boolean {
    return (
        a.buttons === b.buttons &&
        a.lx === b.lx &&
        a.ly === b.ly &&
        a.rx === b.rx &&
        a.ry === b.ry &&
        a.lt === b.lt &&
        a.rt === b.rt
    );
}

/** Whether going from `from` to `state` only lets go of controls: no button newly pressed, nothing pushed further. */
export function onlyLetsGo(state: PadState, from: PadState): boolean {
    const eased = (axis: number, before: number): boolean =>
        axis === 0 || (Math.sign(axis) === Math.sign(before) && Math.abs(axis) <= Math.abs(before));
    return (
        (state.buttons & ~from.buttons) === 0 &&
        state.lt <= from.lt &&
        state.rt <= from.rt &&
        eased(state.lx, from.lx) &&
        eased(state.ly, from.ly) &&
        eased(state.rx, from.rx) &&
        eased(state.ry, from.ry)
    );
}

/** Writes a state at `offset`: buttons u16, four sticks i16, two triggers u8, little endian. */
export function writePadState(view: DataView, offset: number, state: PadState): void {
    view.setUint16(offset, state.buttons & PAD_BUTTON_MASK, true);
    view.setInt16(offset + 2, state.lx, true);
    view.setInt16(offset + 4, state.ly, true);
    view.setInt16(offset + 6, state.rx, true);
    view.setInt16(offset + 8, state.ry, true);
    view.setUint8(offset + 10, state.lt);
    view.setUint8(offset + 11, state.rt);
    // Two reserved bytes keep room for a future field without changing the size.
    view.setUint16(offset + 12, 0, true);
}

/** Reads a state written by {@link writePadState}, or null when it uses undefined bits. */
export function readPadState(view: DataView, offset: number): PadState | null {
    const buttons = view.getUint16(offset, true);
    if ((buttons & ~PAD_BUTTON_MASK) !== 0 || view.getUint16(offset + 12, true) !== 0) return null;
    return {
        buttons,
        lx: view.getInt16(offset + 2, true),
        ly: view.getInt16(offset + 4, true),
        rx: view.getInt16(offset + 6, true),
        ry: view.getInt16(offset + 8, true),
        lt: view.getUint8(offset + 10),
        rt: view.getUint8(offset + 11),
    };
}

/** The subset of the Gamepad API's `Gamepad` this module reads, so tests can build one. */
export interface GamepadLike {
    /** The browser's name for the controller, which includes its maker's USB vendor id. */
    readonly id?: string;
    readonly vibrationActuator?: Pick<GamepadHapticActuator, "playEffect" | "reset"> | null;
    readonly mapping: string;
    readonly connected: boolean;
    readonly buttons: readonly { readonly pressed: boolean; readonly value: number }[];
    readonly axes: readonly number[];
}

// The Gamepad API's "standard" layout, by button index.
const STANDARD_BUTTONS: readonly number[] = [
    PadButton.A,
    PadButton.B,
    PadButton.X,
    PadButton.Y,
    PadButton.LeftShoulder,
    PadButton.RightShoulder,
    0, // Left trigger: analog, read below.
    0, // Right trigger.
    PadButton.Back,
    PadButton.Start,
    PadButton.LeftStick,
    PadButton.RightStick,
    PadButton.DpadUp,
    PadButton.DpadDown,
    PadButton.DpadLeft,
    PadButton.DpadRight,
    PadButton.Guide,
];

const stick = (value: number | undefined): number => {
    if (value === undefined || !Number.isFinite(value)) return 0;
    return Math.round(Math.max(-1, Math.min(1, value)) * 32767);
};

/** Up is negative in the Gamepad API and positive in XInput; never produces -0. */
const flip = (value: number): number => (value === 0 ? 0 : -value);

const trigger = (button: { pressed: boolean; value: number } | undefined): number => {
    if (!button) return 0;
    const value = Number.isFinite(button.value) ? Math.max(0, Math.min(1, button.value)) : 0;
    // An analog trigger reports how far it is pulled, `pressed` included; a digital one may report `pressed` with no
    // value, which counts as fully pulled.
    return Math.round((button.pressed && value === 0 ? 1 : value) * 255);
};

/**
 * Reads a controller as the Gamepad API reports it, or null if the browser does not know its layout: guessing
 * would map buttons wrongly, which is worse than not offering the controller.
 */
export function padStateFromGamepad(gamepad: GamepadLike, touchpad = false): PadState | null {
    if (!gamepad.connected || gamepad.mapping !== "standard") return null;
    let buttons = 0;
    STANDARD_BUTTONS.forEach((bit, index) => {
        if (bit && gamepad.buttons[index]?.pressed) buttons |= bit;
    });
    // Chromium exposes the DS4 touchpad click after the standard buttons.
    if (touchpad && gamepad.buttons[STANDARD_BUTTONS.length]?.pressed) buttons |= PadButton.Touchpad;
    // The Gamepad API's vertical axes grow downwards; XInput's grow upwards. 32767 keeps -1 in range.
    return {
        buttons,
        lx: stick(gamepad.axes[0]),
        ly: flip(stick(gamepad.axes[1])),
        rx: stick(gamepad.axes[2]),
        ry: flip(stick(gamepad.axes[3])),
        lt: trigger(gamepad.buttons[6]),
        rt: trigger(gamepad.buttons[7]),
    };
}

/** Bits of {@link pressedControls} for the triggers, above the buttons' own. */
const LEFT_TRIGGER_PRESSED = 1 << 16;
const RIGHT_TRIGGER_PRESSED = 1 << 17;

/**
 * What is pressed on a controller, as a bit mask: its buttons, and its triggers when pulled past halfway. A bit that
 * appears is a new press, which is how a guest asks to play. Sticks do not count: they are easily nudged.
 */
export function pressedControls(state: PadState): number {
    let pressed = state.buttons;
    if (state.lt > 128) pressed |= LEFT_TRIGGER_PRESSED;
    if (state.rt > 128) pressed |= RIGHT_TRIGGER_PRESSED;
    return pressed;
}

/**
 * Whether a controller is at rest, allowing for worn sticks that never quite centre: a seat starts driving its virtual
 * controller only from such a state.
 */
export function isPadResting(state: PadState): boolean {
    const drift = 0.25 * 32767;
    return (
        state.buttons === 0 &&
        state.lt <= 32 &&
        state.rt <= 32 &&
        Math.abs(state.lx) <= drift &&
        Math.abs(state.ly) <= drift &&
        Math.abs(state.rx) <= drift &&
        Math.abs(state.ry) <= drift
    );
}
