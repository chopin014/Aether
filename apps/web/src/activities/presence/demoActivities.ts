/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type ActivityEnvironment, type GameCandidate, type RegisteredGame } from "./RegisteredGame";
import { ActivityKind, type RecentActivityEntry, type UserActivity } from "./UserActivity";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long sample activities stay before they expire like a real one would. */
const DEMO_LIFETIME = 2 * HOUR;

type Sample = Omit<UserActivity, "id" | "updatedAt" | "expiresAt">;

/** Sample activities that cover each kind and each card layout. */
function samples(now: number): Sample[] {
    return [
        {
            kind: ActivityKind.Playing,
            name: "VALORANT",
            details: "Competitive · Ascent",
            state: "In a party",
            party: { size: 3, max: 5 },
            startedAt: now - 42 * MINUTE,
            origin: "rich-presence",
            game: { platform: "native" },
            join: { kind: "ask" },
        },
        {
            kind: ActivityKind.Playing,
            name: "Deep Rock Galactic",
            details: "Hazard 4 · Mining Expedition",
            startedAt: now - 18 * MINUTE,
            origin: "detected",
            game: { platform: "proton", steamAppId: 548430 },
        },
        {
            kind: ActivityKind.Listening,
            name: "Spotify",
            details: "Mindless Bliss",
            state: "Unlike Pluto",
            startedAt: now - 2 * MINUTE,
            endsAt: now + 3 * MINUTE,
            origin: "media",
        },
        {
            kind: ActivityKind.Playing,
            name: "Counter-Strike 2",
            details: "Premier · Mirage",
            state: "8 : 5",
            startedAt: now - HOUR - 5 * MINUTE,
            origin: "rich-presence",
            game: { platform: "steam", steamAppId: 730 },
            buttons: [{ label: "View match", url: "https://example.org/match" }],
        },
        {
            kind: ActivityKind.Playing,
            name: "VALORANT",
            details: "Unrated · Bind",
            startedAt: now - 7 * MINUTE,
            origin: "rich-presence",
            game: { platform: "native" },
        },
        {
            kind: ActivityKind.Streaming,
            name: "Hollow Knight",
            details: "Steel Soul run",
            startedAt: now - 25 * MINUTE,
            origin: "aether",
            url: "https://example.org/stream",
        },
        {
            kind: ActivityKind.Playing,
            name: "Minecraft",
            startedAt: now - 3 * HOUR,
            origin: "detected",
            game: { platform: "flatpak" },
        },
        {
            kind: ActivityKind.Watching,
            name: "Severance",
            details: "Season 2, Episode 4",
            startedAt: now - 30 * MINUTE,
            origin: "media",
        },
    ];
}

/** A recent-activity list with each badge, like Discord's "Recent activity". */
export function buildDemoRecent(now: number): RecentActivityEntry[] {
    return [
        {
            id: "recent-spotify",
            kind: ActivityKind.Listening,
            name: "Mindless Bliss",
            state: "Unlike Pluto",
            lastSeenAt: now - 7 * HOUR,
            badges: [{ kind: "tracks-this-week", count: 31 }],
        },
        {
            id: "recent-valorant",
            kind: ActivityKind.Playing,
            name: "VALORANT",
            lastSeenAt: now - DAY,
            badges: [{ kind: "returning", lastPlayedAt: now - 7 * 30 * DAY }],
        },
        {
            id: "recent-cs2",
            kind: ActivityKind.Playing,
            name: "Counter-Strike 2",
            platform: "steam",
            lastSeenAt: now - DAY - 3 * HOUR,
            badges: [{ kind: "streak", days: 4 }],
        },
        {
            id: "recent-drg",
            kind: ActivityKind.Playing,
            name: "Deep Rock Galactic",
            platform: "proton",
            lastSeenAt: now - 2 * DAY,
            badges: [{ kind: "marathon", hours: 4 }],
        },
        {
            id: "recent-minecraft",
            kind: ActivityKind.Playing,
            name: "Minecraft",
            platform: "flatpak",
            lastSeenAt: now - 4 * DAY,
            badges: [{ kind: "new-player" }],
        },
    ];
}

/** Sample games for the Registered games page. */
export function buildDemoGames(now: number): { games: RegisteredGame[]; candidates: GameCandidate[] } {
    const game = (
        id: string,
        name: string,
        platform: RegisteredGame["platform"],
        lastPlayedAt: number,
        extra: Partial<RegisteredGame> = {},
    ): RegisteredGame => ({
        id,
        name,
        detectedName: name,
        platform,
        sharing: true,
        hideFromHistory: false,
        addedByUser: false,
        lastPlayedAt,
        playing: false,
        ...extra,
    });
    return {
        games: [
            game("steam:548430", "Deep Rock Galactic", "proton", now, { playing: true }),
            game("steam:730", "Counter-Strike 2", "steam", now - DAY),
            game("heroic:fortnite", "Fortnite", "heroic", now - 3 * DAY, { sharing: false }),
            game("lutris:osu", "osu!", "lutris", now - 9 * DAY),
            game("/home/me/Games/celeste/Celeste", "Celeste", "native", now - 40 * DAY, {
                addedByUser: true,
                detectedName: "Celeste.bin.x86_64",
            }),
        ],
        candidates: [
            {
                pid: 4242,
                key: "exe:demo-balatro",
                name: "Balatro.exe",
                exePath: "/home/me/Games/balatro/Balatro.exe",
                platform: "wine",
            },
        ],
    };
}

/**
 * Give some people sample activities and recent activity, and the signed-in person sample games, so the screens can
 * be tried before detection and the Matrix transport exist. Only used by hand from the developer console.
 */
/** Where demo data can be put: the in-memory source, or the real source's received-activity store. */
export interface DemoTarget {
    setActivities(userId: string, activities: UserActivity[]): void;
    setRecent(userId: string, entries: RecentActivityEntry[] | undefined): void;
    setRegisteredGames?(games: RegisteredGame[]): void;
    setCandidates?(candidates: GameCandidate[]): void;
    setEnvironment?(environment: ActivityEnvironment): void;
}

export function loadDemoActivities(source: DemoTarget, userIds: string[], now = Date.now()): void {
    const list = samples(now);
    userIds.forEach((userId, index) => {
        const sample = list[index % list.length];
        const activity: UserActivity = {
            ...sample,
            id: `demo-${index}`,
            updatedAt: now,
            expiresAt: now + DEMO_LIFETIME,
        };
        source.setActivities(userId, [activity]);
        source.setRecent(userId, buildDemoRecent(now));
    });
    const { games, candidates } = buildDemoGames(now);
    source.setRegisteredGames?.(games);
    source.setCandidates?.(candidates);
    source.setEnvironment?.({ detection: true, wayland: true, richPresence: true });
}
