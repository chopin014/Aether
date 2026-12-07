/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type ActivityPrivacy } from "./ActivityPrivacy";
import { type ActivityEnvironment, type GameCandidate, type RegisteredGame } from "./RegisteredGame";
import { type RecentActivityEntry, type UserActivity } from "./UserActivity";

/** The key a listener receives when the person's own settings or games changed. */
export const OWN_SETTINGS_CHANGED = "*";

/** Fields of a registered game the person can change. */
export type RegisteredGameChange = Partial<Pick<RegisteredGame, "name" | "sharing" | "hideFromHistory">>;

/**
 * Everything the activity screens read and change. Detection on the desktop, Rich Presence, media players and the
 * Matrix transport sit behind it; the UI never talks to them directly.
 */
export interface ActivitySource {
    /** What a person is doing now, as they chose to share it with this viewer. Expired activities are left out. */
    getActivities(userId: string): UserActivity[];
    /** A person's recent activity, or undefined when it is not shared with this viewer. */
    getRecent(userId: string): RecentActivityEntry[] | undefined;
    /** Everyone with a current activity this client knows about. */
    getActiveUserIds(): string[];
    /** The signed-in person's sharing choices. */
    getPrivacy(): ActivityPrivacy;
    setPrivacy(change: Partial<ActivityPrivacy>): void;
    getRegisteredGames(): RegisteredGame[];
    updateGame(id: string, change: RegisteredGameChange): void;
    removeGame(id: string): void;
    /** Running programs that might be games and are not in the list yet. */
    getCandidates(): GameCandidate[];
    /** Add a running program as a game, optionally under another name. */
    addCandidate(pid: number, name?: string): void;
    /** Remove one entry from the person's own recent activity, or all of it when no ID is given. */
    removeRecent(entryId?: string): void;
    /** Tell the detector it recognised a program wrongly. */
    reportDetection(gameId: string): void;
    environment(): ActivityEnvironment;
    /**
     * The person's choices could not be saved to their account yet. They apply on this device already, and saving is
     * retried; other devices see them once it succeeds.
     */
    settingsSaveFailed(): boolean;
    /**
     * Be told when something changes. The listener receives the user IDs whose activity changed, or
     * {@link OWN_SETTINGS_CHANGED} when the person's own choices or games changed.
     */
    subscribe(listener: (changed: string[]) => void): () => void;
}
