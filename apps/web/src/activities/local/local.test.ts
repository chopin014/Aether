/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { DesktopActivitiesState } from "shared-types";
import { describe, expect, it } from "vitest";

import { ActivityKind, type UserActivity } from "../presence/UserActivity";
import { ActivityHistory, historyKey } from "./ActivityHistory";
import { composeLocalActivities } from "./composeLocalActivities";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const state: DesktopActivitiesState = {
    games: [
        {
            key: "Q16972008",
            gameId: "Q16972008",
            name: "Factorio",
            pid: 11,
            exePath: "/s/factorio",
            startedAt: 1000,
            platform: "steam",
            source: "launcher-env",
            store: { distributor: "steam", id: "427520" },
        },
        {
            key: "Q2",
            gameId: "Q2",
            name: "Hades",
            pid: 12,
            exePath: "/h/Hades.exe",
            startedAt: 2000,
            platform: "proton",
            source: "launcher-env",
        },
    ],
    candidates: [],
    richPresence: [
        {
            connectionId: 1,
            clientId: "123",
            pid: 11,
            type: 0,
            name: "Factorio",
            details: "Building the bus",
            party: { size: 2, max: 4 },
            joinable: true,
            gameKey: "Q16972008",
        },
        { connectionId: 2, clientId: "456", type: 0, name: "Visual Studio Code", details: "Editing main.ts" },
        { connectionId: 4, clientId: "999", pid: 12, type: 0, name: "Hades", details: "Escaping", gameKey: "Q2" },
        { connectionId: 3, clientId: "789", type: 0 },
    ],
    media: {
        player: "spotify",
        playerName: "Spotify",
        title: "Mindless Bliss",
        artist: "Unlike Pluto",
        startedAt: 3000,
        endsAt: 200_000,
    },
    environment: { platform: "linux", detection: true, wayland: true, richPresence: true, media: true, knownGames: 2 },
};

describe("composeLocalActivities", () => {
    it("merges Rich Presence into its game, keeps other apps, adds music and respects per-game sharing", () => {
        const activities = composeLocalActivities(
            state,
            { Q2: { sharing: false } },
            { Q16972008: "mxc://example.org/icon" },
            5000,
        );
        expect(activities.map((a) => [a.kind, a.name, a.origin, a.details])).toEqual([
            [ActivityKind.Playing, "Factorio", "rich-presence", "Building the bus"],
            [ActivityKind.Playing, "Visual Studio Code", "rich-presence", "Editing main.ts"],
            [ActivityKind.Listening, "Spotify", "media", "Mindless Bliss"],
        ]);
        expect(activities[0]).toMatchObject({
            party: { size: 2, max: 4 },
            join: { kind: "ask" },
            applicationId: "123",
            game: { id: "Q16972008", steamAppId: 427520, platform: "steam", iconUrl: "mxc://example.org/icon" },
            assets: { largeImageUrl: "mxc://example.org/icon" },
            startedAt: 1000,
        });
        expect(activities[2]).toMatchObject({ state: "Unlike Pluto", endsAt: 200_000 });
    });

    it("returns nothing without desktop state", () => {
        expect(composeLocalActivities(null, {}, {}, 1)).toEqual([]);
    });
});

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
    const map = new Map<string, string>();
    return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

const game = (name: string, startedAt: number): UserActivity => ({
    id: `detected:${name}:${startedAt}`,
    kind: ActivityKind.Playing,
    name,
    game: { id: name },
    startedAt,
    origin: "detected",
    updatedAt: startedAt,
    expiresAt: startedAt + HOUR,
});

describe("ActivityHistory", () => {
    it("marks new players, streaks, marathons and the most played game", () => {
        const history = new ActivityHistory(memoryStorage(), "k");
        const start = new Date(2026, 11, 1, 12).getTime();
        for (let day = 0; day < 3; day++) {
            const t = start + day * DAY;
            for (let m = 0; m <= 200; m += 5) history.observe([game("Hades", t)], t + m * 60_000);
        }
        const [entry] = history.entries(start + 2 * DAY + 200 * 60_000);
        expect(entry.name).toBe("Hades");
        expect(entry.badges).toEqual([{ kind: "new-player" }, { kind: "streak", days: 3 }]);
    });

    it("says someone is returning after a long break", () => {
        const storage = memoryStorage();
        const t0 = Date.UTC(2026, 0, 1);
        new ActivityHistory(storage, "k").observe([game("VALORANT", t0)], t0);
        const later = t0 + 210 * DAY;
        const history = new ActivityHistory(storage, "k");
        history.observe([game("VALORANT", later)], later);
        expect(history.entries(later)[0].badges[0]).toEqual({ kind: "returning", lastPlayedAt: t0 });
    });

    it("counts tracks this week, forgets hidden games and can be cleared", () => {
        const history = new ActivityHistory(memoryStorage(), "k");
        const t = Date.UTC(2026, 11, 4);
        for (let i = 0; i < 6; i++) {
            history.observe(
                [
                    {
                        id: `m${i}`,
                        kind: ActivityKind.Listening,
                        name: "Spotify",
                        details: `Song ${i}`,
                        origin: "media",
                        updatedAt: t,
                        expiresAt: t,
                    },
                ],
                t + i * 200_000,
            );
        }
        history.observe([game("Secret", t)], t, (key) => key === "game:Secret");
        const entries = history.entries(t + 2_000_000);
        expect(entries.map((e) => e.name)).toEqual(["Spotify"]);
        expect(entries[0]).toMatchObject({ details: "Song 5", badges: [{ kind: "tracks-this-week", count: 6 }] });
        expect(historyKey(game("X", 1))).toBe("game:X");
        history.remove();
        expect(history.entries(t)).toEqual([]);
    });
});
