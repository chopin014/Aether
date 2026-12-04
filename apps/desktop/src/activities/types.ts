/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** Where a running game was launched from. Matches the web app's `GamePlatform`. */
export type GamePlatform =
    | "steam"
    | "proton"
    | "heroic"
    | "lutris"
    | "bottles"
    | "flatpak"
    | "wine"
    | "native"
    | "battlenet"
    | "epic"
    | "gog"
    | "xbox"
    | "other";

/** One process as seen by a platform scanner, before any game matching. */
export interface ProcessInfo {
    pid: number;
    /** Parent process id, when the platform reports it. */
    ppid?: number;
    /** Full path of the executable, with forward slashes. For Wine/Proton this is the Windows `.exe` path. */
    exePath: string;
    /** Path of the host binary when it differs from {@link exePath} (for example `wine64-preloader`). */
    hostPath?: string;
    /** Command line arguments after the executable, when known. */
    args: string[];
    /** Process start time in milliseconds since the epoch, when known. */
    startedAt?: number;
    /** A few environment variables that identify games (Steam and umu ids), when readable. */
    env?: Partial<Record<GameEnvKey, string>>;
    /** The process runs under Wine or Proton. */
    wine?: boolean;
    /** The process (or its Steam/launcher ancestry) runs inside a Flatpak sandbox. */
    flatpak?: boolean;
}

/** Environment variables read from game processes. All are set by launchers, never by Aether. */
export const GAME_ENV_KEYS = ["SteamAppId", "SteamGameId", "STEAM_COMPAT_APP_ID", "GAMEID", "STORE", "UMU_ID"] as const;
export type GameEnvKey = (typeof GAME_ENV_KEYS)[number];

/** How a process was recognised, from most to least certain. */
export type MatchSource = "launcher-env" | "install-dir" | "index" | "user" | "candidate";

/** A store identifier for a game, as reported by the store's own files on this machine. */
export interface StoreRef {
    distributor: "steam" | "epic" | "gog" | "xbox_pfn" | "umu" | "battlenet" | "uplay" | "launcher";
    id: string;
}

/** A game the detector currently sees running. */
export interface RunningGame {
    /** Stable key for this game on this machine: the canonical list id when known, else `exe:<path>`. */
    key: string;
    /** Canonical id from the game list (`Q…`, `steam:…`, `gog:…`, …), when the list knows the game. */
    gameId?: string;
    name: string;
    pid: number;
    exePath: string;
    startedAt: number;
    platform: GamePlatform;
    source: MatchSource;
    store?: StoreRef;
    /** The process looks like a launcher rather than the game itself. */
    launcher?: boolean;
}

/** An unrecognised process that looks like a game; the user can add it ("Add it!"). */
export interface GameCandidate {
    pid: number;
    name: string;
    exePath: string;
    platform: GamePlatform;
}

/** Changes the user made to detection on this machine. Keys are {@link RunningGame.key} or `exe:<path>`. */
export interface DetectionOverrides {
    /** Processes the user added by hand, keyed by `exe:<lower-case path>`, with the name to show. */
    added: Record<string, string>;
    /** Games whose name the user changed. */
    renamed: Record<string, string>;
    /** Games the user removed or turned detection off for. */
    disabled: string[];
}

/** What this machine can do, so the UI can explain gaps honestly. */
export interface DetectionEnvironment {
    platform: NodeJS.Platform;
    detection: boolean;
    wayland: boolean;
    richPresence: boolean;
    media: boolean;
    /** Size of the loaded game list, 0 when it could not be loaded. */
    knownGames: number;
}
