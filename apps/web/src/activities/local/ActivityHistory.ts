/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";

import {
    ActivityKind,
    type GamePlatform,
    type RecentActivityBadge,
    type RecentActivityEntry,
    type UserActivity,
} from "../presence/UserActivity";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/** Recent activity covers 30 days, like Discord's profile. */
export const RECENT_WINDOW_MS = 30 * DAY;
/** Records are kept a year so "Returning after N months" can be worked out. */
const KEEP_MS = 365 * DAY;
/** A gap shorter than this joins two sessions (a crash and restart is one session). */
const SESSION_GAP_MS = 10 * 60 * 1000;
const RETURNING_AFTER_MS = 60 * DAY;
const NEW_PLAYER_MS = 14 * DAY;
const STREAK_MIN_DAYS = 3;
const MARATHON_MIN_MS = 3 * HOUR;
const MOST_PLAYED_MIN_MS = 2 * HOUR;
const TRACKS_MIN = 5;
const MAX_ENTRIES = 20;

interface HistoryRecord {
    key: string;
    kind: ActivityKind;
    name: string;
    details?: string;
    state?: string;
    iconUrl?: string;
    platform?: GamePlatform;
    firstSeenAt: number;
    lastSeenAt: number;
    /** `[start, end]` of each session in the last 30 days. */
    sessions: [number, number][];
    /** When the person came back after a long break, and when they had last played before it. */
    returned?: { at: number; previous: number };
    /** Distinct tracks in the last 7 days (music only): `[time, title]`. */
    tracks?: [number, string][];
}

/** The history key for an activity: one per game, one per music player. */
export function historyKey(activity: UserActivity): string {
    if (activity.kind === ActivityKind.Listening) return `music:${activity.name}`;
    return `game:${activity.game?.id ?? activity.name.toLowerCase()}`;
}

function localDay(ms: number): number {
    const d = new Date(ms);
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / DAY);
}

/**
 * The person's own recent activity, kept on this device only (never in account data, so the homeserver does not
 * learn what someone plays). It records sessions per game and tracks per music player and turns them into the
 * profile's recent-activity list with badges.
 */
export class ActivityHistory {
    private records: HistoryRecord[];

    public constructor(
        private readonly storage: Pick<Storage, "getItem" | "setItem"> | undefined,
        private readonly storageKey: string,
    ) {
        this.records = this.load();
    }

    /** Record what is live now. Returns true when the history changed in a way others should see. */
    public observe(activities: UserActivity[], now: number, hidden: (key: string) => boolean = () => false): boolean {
        let changed = false;
        for (const activity of activities) {
            if (activity.kind === ActivityKind.Streaming) continue;
            const key = historyKey(activity);
            if (hidden(key)) continue;
            let record = this.records.find((r) => r.key === key);
            if (!record) {
                record = {
                    key,
                    kind: activity.kind,
                    name: activity.name,
                    firstSeenAt: activity.startedAt ?? now,
                    lastSeenAt: now,
                    sessions: [],
                };
                this.records.push(record);
                changed = true;
            }
            const last = record.sessions.at(-1);
            if (last && now - last[1] <= SESSION_GAP_MS) {
                last[1] = now;
            } else {
                if (record.sessions.length === 0 && record.lastSeenAt < now - RETURNING_AFTER_MS) {
                    record.returned = { at: now, previous: record.lastSeenAt };
                } else if (last && last[1] < now - RETURNING_AFTER_MS) {
                    record.returned = { at: now, previous: last[1] };
                }
                record.sessions.push([Math.min(activity.startedAt ?? now, now), now]);
                changed = true;
            }
            record.lastSeenAt = now;
            record.name = activity.name;
            if (activity.game?.iconUrl) record.iconUrl = activity.game.iconUrl;
            if (activity.game?.platform) record.platform = activity.game.platform;
            if (activity.kind === ActivityKind.Listening && activity.details) {
                if (record.details !== activity.details) changed = true;
                record.details = activity.details;
                record.state = activity.state;
                record.tracks ??= [];
                if (record.tracks.at(-1)?.[1] !== activity.details) record.tracks.push([now, activity.details]);
            }
        }
        this.prune(now);
        this.save();
        return changed;
    }

    /** The recent-activity list with badges, newest first. `live` marks what is happening right now. */
    public entries(now: number, live: Set<string> = new Set()): RecentActivityEntry[] {
        const weekAgo = now - 7 * DAY;
        const playtime = (r: HistoryRecord): number =>
            r.sessions.reduce((sum, [start, end]) => sum + Math.max(0, end - Math.max(start, weekAgo)), 0);
        const games = this.records.filter((r) => r.kind !== ActivityKind.Listening);
        const top = games.reduce<HistoryRecord | undefined>(
            (best, r) => (!best || playtime(r) > playtime(best) ? r : best),
            undefined,
        );
        return this.records
            .filter((r) => r.lastSeenAt >= now - RECENT_WINDOW_MS)
            .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
            .slice(0, MAX_ENTRIES)
            .map((r) => {
                const badges: RecentActivityBadge[] = [];
                if (r.returned && r.returned.at >= now - 7 * DAY)
                    badges.push({ kind: "returning", lastPlayedAt: r.returned.previous });
                else if (r.kind !== ActivityKind.Listening && r.firstSeenAt >= now - NEW_PLAYER_MS)
                    badges.push({ kind: "new-player" });
                const streak = this.streak(r, now);
                if (streak >= STREAK_MIN_DAYS) badges.push({ kind: "streak", days: streak });
                const longest = Math.max(0, ...r.sessions.filter(([, end]) => end >= weekAgo).map(([s, e]) => e - s));
                if (r.kind !== ActivityKind.Listening && longest >= MARATHON_MIN_MS)
                    badges.push({ kind: "marathon", hours: Math.floor(longest / HOUR) });
                if (r === top && playtime(r) >= MOST_PLAYED_MIN_MS)
                    badges.push({ kind: "most-played", hours: Math.floor(playtime(r) / HOUR) });
                const tracks = new Set((r.tracks ?? []).filter(([t]) => t >= weekAgo).map(([, title]) => title)).size;
                if (tracks >= TRACKS_MIN) badges.push({ kind: "tracks-this-week", count: tracks });
                const entry: RecentActivityEntry = {
                    id: r.key,
                    kind: r.kind,
                    name: r.name,
                    lastSeenAt: live.has(r.key) ? now : r.lastSeenAt,
                    badges: badges.slice(0, 2),
                };
                if (r.details) entry.details = r.details;
                if (r.state) entry.state = r.state;
                if (r.iconUrl) entry.iconUrl = r.iconUrl;
                if (r.platform) entry.platform = r.platform;
                return entry;
            });
    }

    /** Remove one entry, or everything. */
    public remove(key?: string): void {
        this.records = key === undefined ? [] : this.records.filter((r) => r.key !== key);
        this.save();
    }

    private streak(record: HistoryRecord, now: number): number {
        const days = new Set(record.sessions.map(([, end]) => localDay(end)));
        let day = localDay(now);
        if (!days.has(day)) day -= 1;
        let count = 0;
        while (days.has(day)) {
            count++;
            day--;
        }
        return count;
    }

    private prune(now: number): void {
        for (const r of this.records) {
            r.sessions = r.sessions.filter(([, end]) => end >= now - RECENT_WINDOW_MS);
            if (r.tracks) r.tracks = r.tracks.filter(([t]) => t >= now - 7 * DAY).slice(-200);
        }
        this.records = this.records.filter((r) => r.lastSeenAt >= now - KEEP_MS);
    }

    private load(): HistoryRecord[] {
        try {
            const raw = this.storage?.getItem(this.storageKey);
            const parsed = raw ? (JSON.parse(raw) as unknown) : [];
            return Array.isArray(parsed) ? (parsed as HistoryRecord[]) : [];
        } catch (e) {
            logger.warn("Unable to read activity history", e);
            return [];
        }
    }

    private save(): void {
        try {
            this.storage?.setItem(this.storageKey, JSON.stringify(this.records));
        } catch (e) {
            logger.warn("Unable to save activity history", e);
        }
    }
}
