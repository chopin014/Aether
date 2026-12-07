/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** Where a detected game was launched from. */
export type DesktopGamePlatform =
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

/** A game the desktop host sees running. */
export interface DesktopRunningGame {
    /** Stable key on this machine: the game list id when known, else a store or `exe:` key. */
    key: string;
    /** Game list id (`Q…`, `steam:…`, …), shared between people so everyone sees the same game. */
    gameId?: string;
    name: string;
    pid: number;
    exePath: string;
    startedAt: number;
    platform: DesktopGamePlatform;
    /** How it was recognised: launcher environment, install folder, game list, user, … */
    source: "launcher-env" | "install-dir" | "index" | "user" | "candidate";
    store?: { distributor: string; id: string };
}

/** An unrecognised program that looks like a game; the user can add it. */
export interface DesktopGameCandidate {
    pid: number;
    /** The key the program gets once added (a hash of its path, never the path itself). */
    key: string;
    name: string;
    exePath: string;
    platform: DesktopGamePlatform;
}

/** Rich Presence a game sent over the Discord-compatible local pipe. */
export interface DesktopRichPresence {
    /** One per game connection; the same connection replaces its activity. */
    connectionId: number;
    /** The game's Discord application id (opaque here). */
    clientId: string;
    pid?: number;
    /** Discord activity type: 0 playing, 2 listening, 3 watching, 5 competing. */
    type: 0 | 2 | 3 | 5;
    /** Name the game sent, or the detected game running under the same process. */
    name?: string;
    details?: string;
    state?: string;
    startedAt?: number;
    endsAt?: number;
    largeText?: string;
    smallText?: string;
    party?: { id?: string; size?: number; max?: number };
    buttons?: { label: string; url: string }[];
    joinable?: boolean;
    /** Key of the detected game this presence belongs to, when known. */
    gameKey?: string;
}

/** The music track playing in a local player (MPRIS on Linux). */
export interface DesktopMediaActivity {
    player: string;
    playerName: string;
    title: string;
    artist?: string;
    album?: string;
    startedAt: number;
    endsAt?: number;
}

/** What detection can do on this machine. */
export interface DesktopActivitiesEnvironment {
    platform: string;
    detection: boolean;
    wayland: boolean;
    richPresence: boolean;
    media: boolean;
    /** Games in the loaded game list; 0 when no list shipped with this build. */
    knownGames: number;
}

export interface DesktopActivitiesState {
    games: DesktopRunningGame[];
    candidates: DesktopGameCandidate[];
    richPresence: DesktopRichPresence[];
    media: DesktopMediaActivity | null;
    environment: DesktopActivitiesEnvironment;
}

/** Detection changes made by the user, kept by the web app and synced between their devices. */
export interface DesktopDetectionOverrides {
    /** Candidate key → name, for programs added by hand. */
    added: Record<string, string>;
    /** Game key → name shown. */
    renamed: Record<string, string>;
    /** Game keys never reported. */
    disabled: string[];
}

export interface DesktopActivitiesConfig {
    /** Detection runs at all. Off = no process scanning, no pipe, nothing read. */
    enabled: boolean;
    richPresence: boolean;
    media: boolean;
    overrides: DesktopDetectionOverrides;
}

export interface DesktopGameSearchResult {
    id: string;
    name: string;
    popular: boolean;
    /** The game's Steam app id, when the list knows it; used to fetch cover art. */
    steamAppId?: string;
}

/** Game detection, Rich Presence and media on the desktop host. Absent on the web. */
export interface DesktopActivitiesApi {
    configure(config: DesktopActivitiesConfig): Promise<void>;
    getState(): Promise<DesktopActivitiesState | null>;
    onState(listener: (state: DesktopActivitiesState) => void): () => void;
    /** Search the game list by name (favourite games picker). */
    searchGames(query: string, limit?: number): Promise<DesktopGameSearchResult[]>;
    /** The game's icon as a PNG data URL, read from the game itself or the store's local cache. */
    gameIcon(game: { exePath?: string; steamAppId?: string }): Promise<string | null>;
    /**
     * The game's portrait cover (2:3) as a JPEG data URL: from Steam's local library cache, else downloaded from
     * Steam's store images. Null when there is none.
     */
    gameCover(game: { steamAppId: string }): Promise<string | null>;
    /**
     * Pick the game's window as the source for the next screen share request, so starting a share streams the game
     * directly (Discord's one-click Go Live). Returns null where windows cannot be preselected (Wayland, no window).
     */
    prepareStream(pid: number): Promise<{ sourceId: string; name: string } | null>;
    /** Forget a window prepared by {@link prepareStream}, when the share did not start. */
    cancelStream(): Promise<void>;
}
