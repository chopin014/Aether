/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
    type ActivityPrivacy,
    activitiesForViewer,
    canSeeActivity,
    canSeeRecentActivity,
    DEFAULT_ACTIVITY_PRIVACY,
    isSharedInSpace,
    isSharingPaused,
    recentForViewer,
} from "./ActivityPrivacy";
import { ActivityKind, type RecentActivityEntry, type UserActivity } from "./UserActivity";

const NOW = 1_800_000_000_000;

function privacy(change: Partial<ActivityPrivacy> = {}): ActivityPrivacy {
    return { ...DEFAULT_ACTIVITY_PRIVACY, ...change };
}

function activity(change: Partial<UserActivity> = {}): UserActivity {
    return {
        id: "a",
        kind: ActivityKind.Playing,
        name: "VALORANT",
        details: "Competitive",
        state: "In a party",
        party: { size: 2, max: 5 },
        buttons: [{ label: "Watch", url: "https://example.org" }],
        join: { kind: "url", url: "steam://joinlobby/1/2" },
        startedAt: NOW - 1000,
        origin: "rich-presence",
        updatedAt: NOW,
        expiresAt: NOW + 1000,
        ...change,
    };
}

describe("ActivityPrivacy", () => {
    it("shares with friends and small Spaces by default", () => {
        const p = privacy();
        expect(canSeeActivity(p, { relation: "friend" }, NOW)).toBe(true);
        expect(canSeeActivity(p, { relation: "space-member", spaceId: "!s", memberCount: 200 }, NOW)).toBe(true);
        expect(canSeeActivity(p, { relation: "space-member", spaceId: "!s", memberCount: 201 }, NOW)).toBe(false);
        expect(canSeeActivity(p, { relation: "other" }, NOW)).toBe(false);
    });

    it("lets a Space override beat the size default", () => {
        const p = privacy({ spaceOverrides: { "!big": true, "!small": false } });
        expect(isSharedInSpace(p, "!big", 50_000)).toBe(true);
        expect(isSharedInSpace(p, "!small", 3)).toBe(false);
        expect(isSharedInSpace(privacy({ spaceDefault: "all" }), "!x", 50_000)).toBe(true);
        expect(isSharedInSpace(privacy({ spaceDefault: "none" }), "!x", 3)).toBe(false);
    });

    it("shows nothing when sharing is off, paused, only-me, or the viewer is hidden", () => {
        const friend = { relation: "friend" as const, userId: "@ana:x" };
        expect(canSeeActivity(privacy({ sharing: false }), friend, NOW)).toBe(false);
        expect(canSeeActivity(privacy({ pausedUntil: NOW + 1 }), friend, NOW)).toBe(false);
        expect(canSeeActivity(privacy({ pausedUntil: NOW - 1 }), friend, NOW)).toBe(true);
        expect(canSeeActivity(privacy({ audience: "nobody" }), friend, NOW)).toBe(false);
        expect(canSeeActivity(privacy({ hiddenFrom: ["@ana:x"] }), friend, NOW)).toBe(false);
        expect(isSharingPaused(privacy({ pausedUntil: NOW + 1 }), NOW)).toBe(true);
    });

    it("keeps Spaces out when only friends may see", () => {
        const p = privacy({ audience: "friends", spaceDefault: "all" });
        expect(canSeeActivity(p, { relation: "space-member", spaceId: "!s", memberCount: 3 }, NOW)).toBe(false);
    });

    it("decides recent activity separately", () => {
        const friend = { relation: "friend" as const };
        const member = { relation: "space-member" as const, spaceId: "!s", memberCount: 5 };
        expect(canSeeRecentActivity(privacy(), friend, NOW)).toBe(true);
        expect(canSeeRecentActivity(privacy(), member, NOW)).toBe(false);
        expect(canSeeRecentActivity(privacy({ historyAudience: "same" }), member, NOW)).toBe(true);
        expect(canSeeRecentActivity(privacy({ historyAudience: "nobody" }), friend, NOW)).toBe(false);
        expect(canSeeRecentActivity(privacy({ keepHistory: false }), friend, NOW)).toBe(false);
        expect(canSeeRecentActivity(privacy({ pausedUntil: NOW + 1000 }), friend, NOW)).toBe(false);
    });

    it("sends recent activity only of shared kinds, and without track names when details are off", () => {
        const friend = { relation: "friend" as const };
        const recent: RecentActivityEntry[] = [
            { id: "g", kind: ActivityKind.Playing, name: "Hades", lastSeenAt: NOW, badges: [] },
            {
                id: "m",
                kind: ActivityKind.Listening,
                name: "Spotify",
                details: "Song title",
                state: "Artist",
                lastSeenAt: NOW,
                badges: [],
            },
        ];
        expect(recentForViewer(privacy(), friend, recent, NOW)).toEqual(recent);
        expect(recentForViewer(privacy({ pausedUntil: NOW + 1000 }), friend, recent, NOW)).toEqual([]);
        expect(
            recentForViewer(
                privacy({ kinds: { ...DEFAULT_ACTIVITY_PRIVACY.kinds, listening: false } }),
                friend,
                recent,
                NOW,
            ),
        ).toEqual([recent[0]]);
        expect(recentForViewer(privacy({ showDetails: false }), friend, recent, NOW)[1]).toEqual({
            id: "m",
            kind: ActivityKind.Listening,
            name: "Spotify",
            lastSeenAt: NOW,
            badges: [],
        });
    });

    it("drops kinds that are not shared", () => {
        const p = privacy({ kinds: { ...DEFAULT_ACTIVITY_PRIVACY.kinds, listening: false } });
        const listening = activity({ id: "l", kind: ActivityKind.Listening, name: "Spotify" });
        expect(activitiesForViewer(p, { relation: "friend" }, [activity(), listening], NOW).map((a) => a.id)).toEqual([
            "a",
        ]);
    });

    it("sends only the name when details are not shared", () => {
        const [seen] = activitiesForViewer(privacy({ showDetails: false }), { relation: "friend" }, [activity()], NOW);
        expect(seen.name).toBe("VALORANT");
        expect(seen.details).toBeUndefined();
        expect(seen.party).toBeUndefined();
        expect(seen.buttons).toBeUndefined();
        expect(seen.join).toBeUndefined();
    });

    it("turns a game link into ask-to-join unless friends may join without asking", () => {
        const friend = { relation: "friend" as const };
        expect(activitiesForViewer(privacy(), friend, [activity()], NOW)[0].join).toEqual({ kind: "ask" });
        expect(
            activitiesForViewer(privacy({ friendsJoinWithoutAsking: true }), friend, [activity()], NOW)[0].join,
        ).toEqual({ kind: "url", url: "steam://joinlobby/1/2" });
        expect(activitiesForViewer(privacy({ allowAskToJoin: false }), friend, [activity()], NOW)[0].join).toBe(
            undefined,
        );
    });

    it("keeps a voice channel joinable, since the room decides who may enter", () => {
        const voice = activity({ join: { kind: "voice", roomId: "!vc" } });
        expect(activitiesForViewer(privacy(), { relation: "friend" }, [voice], NOW)[0].join).toEqual({
            kind: "voice",
            roomId: "!vc",
        });
    });
});
