/** Input and clipboard grants for a seated guest. */
export interface RemotePlayPermissions {
    readonly controller: boolean;
    readonly keyboard: boolean;
    readonly mouse: boolean;
    readonly clipboard: boolean;
}

/** One permission a host can change. */
export type RemotePlayPermission = keyof RemotePlayPermissions;

/** Why this computer cannot give guests virtual controllers. */
export type RemotePlayPadProblem =
    /** No virtual controller support exists for this operating system yet. */
    | "unsupported_os"
    /** Linux: Aether may not create input devices (no write access to /dev/uinput). */
    | "no_permission"
    /** Windows: the virtual controller driver is not installed. */
    | "missing_driver"
    /** The controller helper is missing or stopped working. */
    | "helper_failed";

export type RemotePlayPadStatus = { available: true } | { available: false; problem: RemotePlayPadProblem };

/** A host cursor image and its position relative to the pointer, in pixels. */
export interface RemotePlayCursorShape {
    readonly hash: string;
    readonly png: string;
    readonly x: number;
    readonly y: number;
}

/** Whether the shared surface supports absolute input, and whether the host shows a cursor. */
export type RemotePlayCursorStatus = "visible" | "hidden" | "wayland" | "unavailable";

/** The host cursor state observed by the desktop helper. */
export interface RemotePlayCursor {
    readonly status: RemotePlayCursorStatus;
    readonly shape?: RemotePlayCursorShape;
}

/**
 * What the desktop app reports about the virtual controllers. `id` names the open it answers, so an answer that
 * arrives after its seat was closed and opened again is not taken for the new one.
 */
export type RemotePlayPadEvent =
    /** Current motor magnitudes as unsigned bytes. */
    | { type: "rumble"; seat: number; id: number; strong: number; weak: number }
    | { type: "opened"; seat: number; id: number }
    | { type: "failed"; seat: number; id: number }
    /**
     * The app put the seat's controller at rest by itself, as input stopped being renewed. The next state must be
     * applied even if it is the one applied before.
     */
    | { type: "rested"; seat: number; id: number }
    /** Every controller is gone: the helper stopped. Seats must end. */
    | { type: "lost" }
    /** The keyboard and mouse of the open named `id` exist, or could not be made. */
    | { type: "desk-opened"; id: number }
    | { type: "desk-failed"; id: number }
    /** The app let go of every key and button by itself, as input stopped being renewed. */
    | { type: "desk-rested"; id: number }
    | { type: "desk-cursor"; id: number; cursor: RemotePlayCursor }
    /**
     * The host took back control on this computer, outside the page: with the stop key, from the tray, or by locking
     * the screen. The keyboard and mouse are already gone; the guest must be told.
     */
    | { type: "control-ended"; reason: RemotePlayControlEndReason };

/** How the host took back control. */
export type RemotePlayControlEndReason = "stop_key" | "tray" | "locked";

/** How installing the virtual controller driver went. */
export type RemotePlayDriverInstallResult =
    | "installed"
    /** Installed, but Windows must restart before controllers can be made. */
    | "restart"
    /** The person cancelled, or refused administrator approval. */
    | "cancelled"
    | "failed";

/** The gamepad presented to the host's game. */
export type RemotePlayPadType = "xbox360" | "dualshock4";

/**
 * Narrow bridge to the virtual controllers on the host. Seats are 2 to 4; a state is the 14-byte encoding of a
 * complete controller state. The app releases every controller when input stops being renewed.
 */
export interface RemotePlayPadApi {
    readonly clipboard?: RemotePlayClipboardApi;
    status: () => Promise<RemotePlayPadStatus>;
    /** Makes a seat's controller; `id` comes back with its answer. */
    open: (seat: number, id: number, padType?: RemotePlayPadType) => void;
    apply: (seat: number, state: Uint8Array) => void;
    close: (seat: number) => void;
    /** Must be called at least every 250 ms while any controller is open, or they are all put at rest. */
    renew: () => void;
    onEvent: (listener: (event: RemotePlayPadEvent) => void) => () => void;
    /** Windows: downloads and runs the official driver installer, which asks for administrator approval itself. */
    installDriver: () => Promise<RemotePlayDriverInstallResult>;
    /**
     * Asks the host, in a dialog of the desktop app's own, to let someone control this computer's keyboard and mouse.
     * Resolves true if they agreed. Until they do, the app makes no keyboard or mouse; their answer holds until
     * {@link closeDesk}.
     */
    confirmControl: (displayName: string, userId: string) => Promise<boolean>;
    /** Makes the keyboard and mouse, once confirmed; `id` comes back with the answer. */
    openDesk: (id: number) => void;
    /** Applies a 46-byte keyboard and mouse frame with held buttons and keys, motion and optional absolute position. */
    applyDesk: (frame: Uint8Array) => void;
    /** Lets go of everything, removes the keyboard and mouse, and ends the host's confirmation. */
    closeDesk: () => void;
}

/** A local clipboard read. Oversized text is kept in the main process. */
export type RemotePlayClipboardValue =
    | { readonly text: string; readonly tooLarge?: false }
    | { readonly tooLarge: true };

/** Clipboard access scoped to one remote play session. */
export interface RemotePlayClipboardApi {
    setAccess: (id: string, role: "host" | "guest" | null) => void;
    read: (id: string) => Promise<RemotePlayClipboardValue | null>;
    write: (id: string, text: string) => Promise<boolean>;
    onChange: (listener: (id: string, value: RemotePlayClipboardValue) => void) => () => void;
}
