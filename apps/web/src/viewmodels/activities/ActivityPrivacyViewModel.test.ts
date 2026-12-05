/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { InMemoryActivitySource } from "../../activities/presence/InMemoryActivitySource";
import { PAUSE_INDEFINITELY } from "../../activities/presence/ActivityPrivacy";
import { ActivityKind } from "../../activities/presence/UserActivity";
import { ActivityPrivacyViewModel } from "./ActivityPrivacyViewModel";

const NOW = new Date(2026, 11, 3, 15, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;

const SPACES = [
    { id: "!small", name: "Small", memberCount: 12 },
    { id: "!big", name: "Big", memberCount: 5000 },
];

function setup(): { source: InMemoryActivitySource; vm: ActivityPrivacyViewModel } {
    const source = new InMemoryActivitySource({ now: () => NOW });
    const client = {
        getSafeUserId: () => "@me:x",
        getUser: (id: string) => (id === "@ana:x" ? { displayName: "Ana" } : null),
    } as unknown as MatrixClient;
    const vm = new ActivityPrivacyViewModel({ client, source, listSpaces: () => SPACES, now: () => NOW });
    return { source, vm };
}

describe("ActivityPrivacyViewModel", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("shows the defaults: sharing with friends and small Spaces", () => {
        const { vm } = setup();
        const snapshot = vm.getSnapshot();
        expect(snapshot.sharing).toBe(true);
        expect(snapshot.audience).toBe("friends-and-spaces");
        expect(snapshot.spaceDefault).toBe("small");
        expect(snapshot.spaces.map((s) => [s.id, s.shared])).toEqual([
            ["!small", true],
            ["!big", false],
        ]);
        expect(snapshot.pausedUntilLabel).toBeUndefined();
        vm.dispose();
    });

    it("previews an example as a friend sees it when nothing is going on", () => {
        const { vm } = setup();
        const { preview } = vm.getSnapshot();
        expect(preview.example).toBe(true);
        expect(preview.viewer).toBe("friend");
        expect(preview.activities[0]).toMatchObject({ name: "Deep Rock Galactic", details: expect.any(String) });
        vm.dispose();
    });

    it("previews the person's real activity, through the same rules others get", () => {
        const { vm, source } = setup();
        source.setActivities("@me:x", [
            {
                id: "real",
                kind: ActivityKind.Playing,
                name: "osu!",
                details: "Hard",
                origin: "detected",
                updatedAt: NOW,
                expiresAt: NOW + HOUR,
            },
        ]);
        expect(vm.getSnapshot().preview).toMatchObject({ example: false, activities: [{ name: "osu!" }] });
        vm.setShowDetails(false);
        expect(vm.getSnapshot().preview.activities[0].details).toBeUndefined();
        vm.setPreviewViewer("space", "!big");
        expect(vm.getSnapshot().preview).toMatchObject({ viewer: "space", spaceId: "!big", activities: [] });
        vm.setPreviewViewer("space", "!small");
        expect(vm.getSnapshot().preview.activities).toHaveLength(1);
        vm.setPreviewViewer("other");
        expect(vm.getSnapshot().preview.activities).toEqual([]);
        vm.dispose();
    });

    it("pauses for a while and resumes", () => {
        const { vm, source } = setup();
        vm.pause("1h");
        expect(source.getPrivacy().pausedUntil).toBe(NOW + HOUR);
        expect(vm.getSnapshot().pausedUntilLabel).toBeTruthy();
        expect(vm.getSnapshot().preview.activities).toEqual([]);
        vm.pause("tomorrow");
        expect(source.getPrivacy().pausedUntil).toBe(new Date(2026, 11, 4).getTime());
        vm.pause("forever");
        expect(source.getPrivacy().pausedUntil).toBe(PAUSE_INDEFINITELY);
        vm.resume();
        expect(source.getPrivacy().pausedUntil).toBeUndefined();
        expect(vm.getSnapshot().pausedUntilLabel).toBeUndefined();
        vm.dispose();
    });

    it("turning sharing back on ends a pause", () => {
        const { vm, source } = setup();
        vm.pause("8h");
        vm.setSharing(false);
        expect(source.getPrivacy().sharing).toBe(false);
        vm.setSharing(true);
        expect(source.getPrivacy()).toMatchObject({ sharing: true, pausedUntil: undefined });
        vm.dispose();
    });

    it("applies a new Space default only to new Spaces until asked", () => {
        const { vm, source } = setup();
        vm.setSpaceDefault("all");
        // The big Space keeps not sharing until the person agrees.
        expect(vm.getSnapshot().pendingSpaceDefault).toEqual({ value: "all", affected: 1 });
        expect(vm.getSnapshot().spaces.find((s) => s.id === "!big")?.shared).toBe(false);
        vm.applySpaceDefault(true);
        expect(vm.getSnapshot().pendingSpaceDefault).toBeUndefined();
        expect(source.getPrivacy().spaceOverrides).toEqual({});
        expect(vm.getSnapshot().spaces.find((s) => s.id === "!big")?.shared).toBe(true);

        vm.setSpaceDefault("none");
        vm.applySpaceDefault(false);
        expect(vm.getSnapshot().spaces.map((s) => s.shared)).toEqual([true, true]);
        vm.dispose();
    });

    it("changes one Space, kinds, joining and history", () => {
        const { vm, source } = setup();
        vm.setSpaceShared("!big", true);
        vm.setKind("listening", false);
        vm.setAllowAskToJoin(false);
        vm.setFriendsJoinWithoutAsking(true);
        vm.setKeepHistory(false);
        vm.setHistoryAudience("nobody");
        vm.setAudience("friends");
        expect(source.getPrivacy()).toMatchObject({
            spaceOverrides: { "!big": true },
            kinds: { listening: false, playing: true },
            allowAskToJoin: false,
            friendsJoinWithoutAsking: true,
            keepHistory: false,
            historyAudience: "nobody",
            audience: "friends",
        });
        const removeRecent = vi.spyOn(source, "removeRecent");
        vm.clearHistory();
        expect(removeRecent).toHaveBeenCalledWith();
        vm.dispose();
    });

    it("lists and un-hides people", () => {
        const { vm, source } = setup();
        source.setPrivacy({ hiddenFrom: ["@ana:x", "@bob:x"] });
        expect(vm.getSnapshot().hiddenPeople.map((p) => p.name)).toEqual(["Ana", "@bob:x"]);
        vm.unhidePerson("@ana:x");
        expect(source.getPrivacy().hiddenFrom).toEqual(["@bob:x"]);
        vm.dispose();
    });
});
