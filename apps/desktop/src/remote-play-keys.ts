/**
 * Keys a guest given control may press on the host, by USB HID keyboard usage, and what each is on the host's
 * system: a Linux input event code, and a Windows scan code. The helper only accepts these keys, so no guest can
 * press keys that are not on an ordinary keyboard, such as power or sleep.
 */

/** Windows: the scan code is extended (sent with an E0 prefix). */
export const WIN_EXTENDED = 0x100;
/** Windows: not a scan code but a virtual key, for keys whose scan code sequence Windows cannot be sent. */
export const WIN_VIRTUAL_KEY = 0x8000;

/** HID usage, Linux event code, Windows scan code. */
const KEYS: readonly (readonly [number, number, number])[] = [
    // Letters A to Z.
    [0x04, 30, 0x1e],
    [0x05, 48, 0x30],
    [0x06, 46, 0x2e],
    [0x07, 32, 0x20],
    [0x08, 18, 0x12],
    [0x09, 33, 0x21],
    [0x0a, 34, 0x22],
    [0x0b, 35, 0x23],
    [0x0c, 23, 0x17],
    [0x0d, 36, 0x24],
    [0x0e, 37, 0x25],
    [0x0f, 38, 0x26],
    [0x10, 50, 0x32],
    [0x11, 49, 0x31],
    [0x12, 24, 0x18],
    [0x13, 25, 0x19],
    [0x14, 16, 0x10],
    [0x15, 19, 0x13],
    [0x16, 31, 0x1f],
    [0x17, 20, 0x14],
    [0x18, 22, 0x16],
    [0x19, 47, 0x2f],
    [0x1a, 17, 0x11],
    [0x1b, 45, 0x2d],
    [0x1c, 21, 0x15],
    [0x1d, 44, 0x2c],
    // Digits 1 to 9, then 0.
    [0x1e, 2, 0x02],
    [0x1f, 3, 0x03],
    [0x20, 4, 0x04],
    [0x21, 5, 0x05],
    [0x22, 6, 0x06],
    [0x23, 7, 0x07],
    [0x24, 8, 0x08],
    [0x25, 9, 0x09],
    [0x26, 10, 0x0a],
    [0x27, 11, 0x0b],
    [0x28, 28, 0x1c], // Enter
    [0x29, 1, 0x01], // Escape
    [0x2a, 14, 0x0e], // Backspace
    [0x2b, 15, 0x0f], // Tab
    [0x2c, 57, 0x39], // Space
    [0x2d, 12, 0x0c], // Minus
    [0x2e, 13, 0x0d], // Equal
    [0x2f, 26, 0x1a], // BracketLeft
    [0x30, 27, 0x1b], // BracketRight
    [0x31, 43, 0x2b], // Backslash
    [0x32, 43, 0x2b], // IntlHash: the same key position as Backslash on ISO layouts
    [0x33, 39, 0x27], // Semicolon
    [0x34, 40, 0x28], // Quote
    [0x35, 41, 0x29], // Backquote
    [0x36, 51, 0x33], // Comma
    [0x37, 52, 0x34], // Period
    [0x38, 53, 0x35], // Slash
    [0x39, 58, 0x3a], // CapsLock
    // F1 to F12.
    [0x3a, 59, 0x3b],
    [0x3b, 60, 0x3c],
    [0x3c, 61, 0x3d],
    [0x3d, 62, 0x3e],
    [0x3e, 63, 0x3f],
    [0x3f, 64, 0x40],
    [0x40, 65, 0x41],
    [0x41, 66, 0x42],
    [0x42, 67, 0x43],
    [0x43, 68, 0x44],
    [0x44, 87, 0x57],
    [0x45, 88, 0x58],
    [0x46, 99, WIN_EXTENDED | 0x37], // PrintScreen
    [0x47, 70, 0x46], // ScrollLock
    [0x48, 119, WIN_VIRTUAL_KEY | 0x13], // Pause
    [0x49, 110, WIN_EXTENDED | 0x52], // Insert
    [0x4a, 102, WIN_EXTENDED | 0x47], // Home
    [0x4b, 104, WIN_EXTENDED | 0x49], // PageUp
    [0x4c, 111, WIN_EXTENDED | 0x53], // Delete
    [0x4d, 107, WIN_EXTENDED | 0x4f], // End
    [0x4e, 109, WIN_EXTENDED | 0x51], // PageDown
    [0x4f, 106, WIN_EXTENDED | 0x4d], // ArrowRight
    [0x50, 105, WIN_EXTENDED | 0x4b], // ArrowLeft
    [0x51, 108, WIN_EXTENDED | 0x50], // ArrowDown
    [0x52, 103, WIN_EXTENDED | 0x48], // ArrowUp
    [0x53, 69, WIN_VIRTUAL_KEY | 0x90], // NumLock
    [0x54, 98, WIN_EXTENDED | 0x35], // NumpadDivide
    [0x55, 55, 0x37], // NumpadMultiply
    [0x56, 74, 0x4a], // NumpadSubtract
    [0x57, 78, 0x4e], // NumpadAdd
    [0x58, 96, WIN_EXTENDED | 0x1c], // NumpadEnter
    // Numpad 1 to 9, then 0 and the decimal point.
    [0x59, 79, 0x4f],
    [0x5a, 80, 0x50],
    [0x5b, 81, 0x51],
    [0x5c, 75, 0x4b],
    [0x5d, 76, 0x4c],
    [0x5e, 77, 0x4d],
    [0x5f, 71, 0x47],
    [0x60, 72, 0x48],
    [0x61, 73, 0x49],
    [0x62, 82, 0x52],
    [0x63, 83, 0x53],
    [0x64, 86, 0x56], // IntlBackslash
    [0x65, 127, WIN_EXTENDED | 0x5d], // ContextMenu
    [0x67, 117, 0x59], // NumpadEqual
    // F13 to F24.
    [0x68, 183, 0x64],
    [0x69, 184, 0x65],
    [0x6a, 185, 0x66],
    [0x6b, 186, 0x67],
    [0x6c, 187, 0x68],
    [0x6d, 188, 0x69],
    [0x6e, 189, 0x6a],
    [0x6f, 190, 0x6b],
    [0x70, 191, 0x6c],
    [0x71, 192, 0x6d],
    [0x72, 193, 0x6e],
    [0x73, 194, 0x76],
    [0x7f, 113, WIN_EXTENDED | 0x20], // AudioVolumeMute
    [0x80, 115, WIN_EXTENDED | 0x30], // AudioVolumeUp
    [0x81, 114, WIN_EXTENDED | 0x2e], // AudioVolumeDown
    [0x85, 121, 0x7e], // NumpadComma
    [0x87, 89, 0x73], // IntlRo
    [0x88, 93, 0x70], // KanaMode
    [0x89, 124, 0x7d], // IntlYen
    [0x8a, 92, 0x79], // Convert
    [0x8b, 94, 0x7b], // NonConvert
    [0xe0, 29, 0x1d], // ControlLeft
    [0xe1, 42, 0x2a], // ShiftLeft
    [0xe2, 56, 0x38], // AltLeft
    [0xe3, 125, WIN_EXTENDED | 0x5b], // MetaLeft
    [0xe4, 97, WIN_EXTENDED | 0x1d], // ControlRight
    [0xe5, 54, 0x36], // ShiftRight
    [0xe6, 100, WIN_EXTENDED | 0x38], // AltRight
    [0xe7, 126, WIN_EXTENDED | 0x5c], // MetaRight
];

const LINUX = new Map(KEYS.map(([usage, linux]) => [usage, linux]));
const WINDOWS = new Map(KEYS.map(([usage, , windows]) => [usage, windows]));

/** The host's code for a HID usage, or undefined for a key guests may not press. */
export function hostKeyCode(usage: number, platform: NodeJS.Platform): number | undefined {
    return (platform === "win32" ? WINDOWS : LINUX).get(usage);
}

/** Every Linux event code a guest may press: the helper's own list must match it. */
export const LINUX_KEY_CODES: readonly number[] = [...new Set(KEYS.map(([, linux]) => linux))].sort((a, b) => a - b);

/** Every Windows code a guest may press: the helper's own list must match it. */
export const WINDOWS_KEY_CODES: readonly number[] = [...new Set(KEYS.map(([, , windows]) => windows))].sort(
    (a, b) => a - b,
);

const ESCAPE = 0x29;
const CONTROLS = [0xe0, 0xe4];
const SHIFTS = [0xe1, 0xe5];
const ALTS = [0xe2, 0xe6];

/**
 * Whether pressing Escape with the keys in `held` would make the host's stop key, Ctrl+Alt+Shift+Escape. A guest's
 * input never makes it: the key belongs to the host.
 */
export function makesStopKey(held: ReadonlySet<number>, usage: number): boolean {
    const any = (usages: number[]): boolean => usages.some((u) => held.has(u));
    return usage === ESCAPE && any(CONTROLS) && any(SHIFTS) && any(ALTS);
}

/** The stop key, as Electron names its accelerators. */
export const STOP_ACCELERATOR = "Control+Alt+Shift+Escape";
/** The stop key as people read it. */
export const STOP_KEY_LABEL = "Ctrl+Alt+Shift+Esc";
