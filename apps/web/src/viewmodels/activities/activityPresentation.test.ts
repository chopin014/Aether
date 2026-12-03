/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { ActivityKind, type UserActivity } from "../../activities/presence/UserActivity";
import {
    groupKey,
    isSafeLink,
    nextActivityExpiry,
    platformLabel,
    primaryActivity,
    statusItems,
    toCardData,
    toRecentItem,
} from "./activityPresentation";

function activity(change: Partial<UserActivity> = {}): UserActivity {
    return {
        id: "a",
        kind: ActivityKind.Playing,
        name: "VALORANT",
        origin: "detected",
        updatedAt: 0,
        expiresAt: 100,
        ...change,
    };
}

describe("activityPresentation", () => {
    it("names a stream before a game, and a game before music", () => {
        const music = activity({ id: "m", kind: ActivityKind.Listening, name: "Spotify" });
        const stream = activity({ id: "s", kind: ActivityKind.Streaming, name: "Hollow Knight" });
        expect(primaryActivity([music, activity(), stream])?.id).toBe("s");
        expect(statusItems([music, activity()], "General")).toEqual([
            { kind: "playing", name: "VALORANT" },
            { kind: "listening", name: "Spotify" },
            { kind: "voice", name: "General" },
        ]);
    });

    it("names the same game once when detection and Rich Presence both report it", () => {
        expect(statusItems([activity(), activity({ id: "b", name: "valorant" })])).toHaveLength(1);
    });

    it("maps an activity onto a card, keeping only web links as buttons", () => {
        const card = toCardData(
            activity({
                party: { size: 2, max: 5 },
                assets: { largeImageUrl: "https://img/large", smallImageUrl: "https://img/small", smallText: "RP" },
                game: { platform: "proton", iconUrl: "https://img/icon" },
                buttons: [
                    { label: "Site", url: "https://example.org" },
                    { label: "Bad", url: "javascript:alert(1)" },
                ],
                join: { kind: "ask" },
            }),
        );
        expect(card).toMatchObject({
            kind: "playing",
            partySize: 2,
            partyMax: 5,
            imageUrl: "https://img/large",
            badgeImageUrl: "https://img/small",
            platformLabel: "Proton",
            join: "ask",
        });
        expect(card.buttons).toEqual([{ label: "Site", url: "https://example.org" }]);
        expect(toCardData(activity({ join: { kind: "voice", roomId: "!r" } })).join).toBe("join");
    });

    it("maps a recent entry onto a row", () => {
        expect(
            toRecentItem({
                id: "r",
                kind: ActivityKind.Listening,
                name: "Mindless Bliss",
                state: "Unlike Pluto",
                lastSeenAt: 5,
                badges: [{ kind: "new-player" }],
                platform: "steam",
            }),
        ).toEqual({
            id: "r",
            kind: "listening",
            name: "Mindless Bliss",
            detail: "Unlike Pluto",
            imageUrl: undefined,
            platformLabel: "Steam",
            lastSeenAt: 5,
            badges: [{ kind: "new-player" }],
        });
    });

    it("groups by Steam app when known, else by name", () => {
        expect(groupKey(activity({ name: " Deep Rock ", game: { steamAppId: 548430 } }))).toBe("0:548430");
        expect(groupKey(activity({ name: " Deep Rock " }))).toBe("0:deep rock");
    });

    it("accepts only web links", () => {
        expect(isSafeLink("https://example.org")).toBe(true);
        expect(isSafeLink("http://example.org")).toBe(true);
        expect(isSafeLink("steam://run/1")).toBe(false);
        expect(isSafeLink("not a url")).toBe(false);
    });

    it("finds the next expiry among people", () => {
        const byUser: Record<string, UserActivity[]> = {
            a: [activity({ expiresAt: 50 })],
            b: [activity({ expiresAt: 20 }), activity({ expiresAt: 90 })],
        };
        expect(nextActivityExpiry((id) => byUser[id] ?? [], ["a", "b"])).toBe(20);
        expect(nextActivityExpiry(() => [], ["a"])).toBeUndefined();
    });

    it("labels launchers", () => {
        expect(platformLabel("heroic")).toBe("Heroic");
        expect(platformLabel(undefined)).toBeUndefined();
        expect(platformLabel("native")).toBeTruthy();
    });
});
