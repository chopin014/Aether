/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";

import { type ActivitySource, OWN_SETTINGS_CHANGED, type RegisteredGameChange } from "./ActivitySource";
import { type ActivityPrivacy, DEFAULT_ACTIVITY_PRIVACY } from "./ActivityPrivacy";
import { type ActivityEnvironment, type GameCandidate, type RegisteredGame } from "./RegisteredGame";
import { isActivityFresh, type RecentActivityEntry, type UserActivity } from "./UserActivity";

/** Where the person's own sharing choices are kept between sessions. */
export const ACTIVITY_PRIVACY_STORAGE_KEY = "mx_activity_privacy";

interface Options {
    /** Keeps the person's own choices; omitted in tests. */
    storage?: Pick<Storage, "getItem" | "setItem">;
    /** The clock, replaceable in tests. */
    now?: () => number;
    environment?: ActivityEnvironment;
    /** The signed-in person, whose recent activity may be removed. Without it, any list may be. */
    ownUserId?: () => string | null | undefined;
}

/**
 * An activity source held in memory. It lets the screens work before detection and the Matrix transport exist, and
 * gives tests and stories a source they can fill by hand. Other people's activities are taken as already filtered by
 * the person who shared them.
 */
export class InMemoryActivitySource implements ActivitySource {
    private readonly activities = new Map<string, UserActivity[]>();
    private readonly recent = new Map<string, RecentActivityEntry[]>();
    private readonly listeners = new Set<(changed: string[]) => void>();
    private privacy: ActivityPrivacy;
    private games: RegisteredGame[] = [];
    private candidates: GameCandidate[] = [];
    private env: ActivityEnvironment;
    private readonly now: () => number;
    private readonly storage?: Pick<Storage, "getItem" | "setItem">;
    private readonly ownUserId?: () => string | null | undefined;

    public constructor(options: Options = {}) {
        this.ownUserId = options.ownUserId;
        this.now = options.now ?? ((): number => Date.now());
        this.storage = options.storage;
        this.env = options.environment ?? { detection: false, wayland: false, richPresence: false };
        this.privacy = this.loadPrivacy();
    }

    public getActivities(userId: string): UserActivity[] {
        const now = this.now();
        return (this.activities.get(userId) ?? []).filter((activity) => isActivityFresh(activity, now));
    }

    public getRecent(userId: string): RecentActivityEntry[] | undefined {
        return this.recent.get(userId);
    }

    public getActiveUserIds(): string[] {
        return [...this.activities.keys()].filter((userId) => this.getActivities(userId).length > 0);
    }

    public getPrivacy(): ActivityPrivacy {
        return this.privacy;
    }

    public setPrivacy(change: Partial<ActivityPrivacy>): void {
        this.privacy = { ...this.privacy, ...change };
        try {
            this.storage?.setItem(ACTIVITY_PRIVACY_STORAGE_KEY, JSON.stringify(this.privacy));
        } catch (error) {
            logger.warn("Unable to save activity privacy", error);
        }
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    public getRegisteredGames(): RegisteredGame[] {
        return this.games;
    }

    public updateGame(id: string, change: RegisteredGameChange): void {
        this.games = this.games.map((game) => (game.id === id ? { ...game, ...change } : game));
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    public removeGame(id: string): void {
        this.games = this.games.filter((game) => game.id !== id);
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    public getCandidates(): GameCandidate[] {
        return this.candidates;
    }

    public addCandidate(pid: number, name?: string): void {
        const candidate = this.candidates.find((c) => c.pid === pid);
        if (!candidate) return;
        this.candidates = this.candidates.filter((c) => c.pid !== pid);
        this.games = [
            {
                id: candidate.key,
                name: name?.trim() || candidate.name,
                detectedName: candidate.name,
                platform: candidate.platform,
                exePath: candidate.exePath,
                sharing: true,
                hideFromHistory: false,
                addedByUser: true,
                lastPlayedAt: this.now(),
                playing: true,
            },
            ...this.games,
        ];
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    public removeRecent(entryId?: string): void {
        // Only the person's own history can be changed.
        const own = this.ownUserId?.();
        const changed: string[] = [];
        for (const [userId, entries] of this.recent) {
            if (own && userId !== own) continue;
            const kept = entryId === undefined ? [] : entries.filter((entry) => entry.id !== entryId);
            if (kept.length !== entries.length) {
                this.recent.set(userId, kept);
                changed.push(userId);
            }
        }
        if (changed.length) this.emit(changed);
    }

    public reportDetection(gameId: string): void {
        logger.info(`Activity detection reported as wrong for ${gameId}`);
    }

    public environment(): ActivityEnvironment {
        return this.env;
    }

    public settingsSaveFailed(): boolean {
        return false;
    }

    public subscribe(listener: (changed: string[]) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Replace what a person is doing. An empty list clears it. */
    public setActivities(userId: string, activities: UserActivity[]): void {
        if (activities.length) this.activities.set(userId, activities);
        else this.activities.delete(userId);
        this.emit([userId]);
    }

    /** Replace a person's recent activity; undefined means it is not shared. */
    public setRecent(userId: string, entries: RecentActivityEntry[] | undefined): void {
        if (entries) this.recent.set(userId, entries);
        else this.recent.delete(userId);
        this.emit([userId]);
    }

    public setRegisteredGames(games: RegisteredGame[]): void {
        this.games = games;
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    public setCandidates(candidates: GameCandidate[]): void {
        this.candidates = candidates;
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    public setEnvironment(environment: ActivityEnvironment): void {
        this.env = environment;
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    /** Forget everything other people shared, such as on logout. */
    public clear(): void {
        const changed = [...new Set([...this.activities.keys(), ...this.recent.keys()])];
        this.activities.clear();
        this.recent.clear();
        if (changed.length) this.emit(changed);
    }

    private emit(changed: string[]): void {
        for (const listener of this.listeners) listener(changed);
    }

    private loadPrivacy(): ActivityPrivacy {
        try {
            const saved = this.storage?.getItem(ACTIVITY_PRIVACY_STORAGE_KEY);
            if (saved) {
                const parsed = JSON.parse(saved) as Partial<ActivityPrivacy>;
                // Merge so settings added later get their defaults.
                return {
                    ...DEFAULT_ACTIVITY_PRIVACY,
                    ...parsed,
                    kinds: { ...DEFAULT_ACTIVITY_PRIVACY.kinds, ...parsed.kinds },
                };
            }
        } catch (error) {
            logger.warn("Unable to read activity privacy", error);
        }
        return DEFAULT_ACTIVITY_PRIVACY;
    }
}
