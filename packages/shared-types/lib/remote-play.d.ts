/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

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

/**
 * What the desktop app reports about the virtual controllers. `id` names the open it answers, so an answer that
 * arrives after its seat was closed and opened again is not taken for the new one.
 */
export type RemotePlayPadEvent =
    | { type: "opened"; seat: number; id: number }
    | { type: "failed"; seat: number; id: number }
    /**
     * The app put the seat's controller at rest by itself, as input stopped being renewed. The next state must be
     * applied even if it is the one applied before.
     */
    | { type: "rested"; seat: number; id: number }
    /** Every controller is gone: the helper stopped. Seats must end. */
    | { type: "lost" };

/** How installing the virtual controller driver went. */
export type RemotePlayDriverInstallResult =
    | "installed"
    /** Installed, but Windows must restart before controllers can be made. */
    | "restart"
    /** The person cancelled, or refused administrator approval. */
    | "cancelled"
    | "failed";

/**
 * Narrow bridge to the virtual controllers on the host. Seats are 2 to 4; a state is the 14-byte encoding of a
 * complete controller state. The app releases every controller when input stops being renewed.
 */
export interface RemotePlayPadApi {
    status: () => Promise<RemotePlayPadStatus>;
    /** Makes a seat's controller; `id` comes back with its answer. */
    open: (seat: number, id: number) => void;
    apply: (seat: number, state: Uint8Array) => void;
    close: (seat: number) => void;
    /** Must be called at least every 250 ms while any controller is open, or they are all put at rest. */
    renew: () => void;
    onEvent: (listener: (event: RemotePlayPadEvent) => void) => () => void;
    /** Windows: downloads and runs the official driver installer, which asks for administrator approval itself. */
    installDriver: () => Promise<RemotePlayDriverInstallResult>;
}
