/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type GamePlatform } from "./UserActivity";

/** A game the detector has seen on this computer, or one the person added by hand. */
export interface RegisteredGame {
    /** The detector's key, such as `steam:548430` or an executable path. */
    id: string;
    /** The name shown to others; a rename wins over the detected name. */
    name: string;
    detectedName: string;
    platform: GamePlatform;
    iconUrl?: string;
    exePath?: string;
    /** Activity from this game is shared. When off, the game is still recognised but never shown to anyone. */
    sharing: boolean;
    /** Leave this game out of recent activity. */
    hideFromHistory: boolean;
    addedByUser: boolean;
    lastPlayedAt?: number;
    playing: boolean;
}

/** A running program that looks like a game but is not in the game list, offered by "Add it!". */
export interface GameCandidate {
    pid: number;
    /** The key the program gets once added; never its path, which stays on this computer. */
    key: string;
    name: string;
    exePath: string;
    platform: GamePlatform;
}

/** What the computer Aether runs on can do for activities. */
export interface ActivityEnvironment {
    /** Games are detected here (the desktop app). */
    detection: boolean;
    /** A Wayland session, where the focused window cannot be read. */
    wayland: boolean;
    /** Games can send Rich Presence to Aether. */
    richPresence: boolean;
}
