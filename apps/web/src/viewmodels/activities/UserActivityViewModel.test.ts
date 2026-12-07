/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import { InMemoryActivitySource } from "../../activities/presence/InMemoryActivitySource";
import { buildDemoRecent } from "../../activities/presence/demoActivities";
import { ActivityKind, type UserActivity } from "../../activities/presence/UserActivity";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { UserActivityViewModel } from "./UserActivityViewModel";

const NOW = 1_800_000_000_000;

function activity(change: Partial<UserActivity> = {}): UserActivity {
    return {
        id: "a",
        kind: ActivityKind.Playing,
        name: "VALORANT",
        startedAt: NOW - 60_000,
        origin: "rich-presence",
        join: { kind: "ask" },
        updatedAt: NOW,
        expiresAt: NOW + 60_000,
        ...change,
    };
}

function setup(isMe = false): {
    source: InMemoryActivitySource;
    vm: UserActivityViewModel;
    message: ReturnType<typeof vi.fn>;
    openUrl: ReturnType<typeof vi.fn>;
    openPrivacySettings: ReturnType<typeof vi.fn>;
    onClose: ReturnType<typeof vi.fn>;
} {
    const source = new InMemoryActivitySource({ now: () => NOW, ownUserId: () => (isMe ? "@ana:x" : "@me:x") });
    source.setActivities("@ana:x", [
        activity({ id: "music", kind: ActivityKind.Listening, name: "Spotify", join: undefined }),
        activity(),
    ]);
    source.setRecent("@ana:x", buildDemoRecent(NOW));
    const message = vi.fn();
    const openUrl = vi.fn();
    const openPrivacySettings = vi.fn();
    const onClose = vi.fn();
    const vm = new UserActivityViewModel({
        userId: "@ana:x",
        isMe,
        source,
        displayName: "Ana",
        message,
        onClose,
        openUrl,
        openPrivacySettings,
        listSpaces: () => [
            { id: "!small", name: "Small", memberCount: 12 },
            { id: "!big", name: "Big", memberCount: 50_000 },
        ],
        now: () => NOW,
    });
    return { source, vm, message, openUrl, openPrivacySettings, onClose };
}

describe("UserActivityViewModel", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("shows someone's activities most important first, with their recent activity", () => {
        const { vm } = setup();
        const snapshot = vm.getSnapshot();
        expect(snapshot.isMe).toBe(false);
        expect(snapshot.activities.map((a) => a.id)).toEqual(["a", "music"]);
        expect(snapshot.activities[0].join).toBe("ask");
        expect(snapshot.recent).toHaveLength(5);
        expect(snapshot.sharingSummary).toBeUndefined();
        vm.dispose();
    });

    it("follows changes to that person only", () => {
        const { vm, source } = setup();
        const listener = vi.fn();
        vm.subscribe(listener);
        source.setActivities("@someone-else:x", [activity()]);
        expect(listener).not.toHaveBeenCalled();
        source.setActivities("@ana:x", []);
        expect(vm.getSnapshot().activities).toEqual([]);
        vm.dispose();
    });

    it("asks to join through a direct message", () => {
        const { vm, message } = setup();
        vm.askToJoin("a");
        expect(message).toHaveBeenCalledWith(expect.stringContaining("VALORANT"));
        vm.askToJoin("missing");
        expect(message).toHaveBeenCalledTimes(1);
        vm.dispose();
    });

    it("joins a voice channel, follows a game link, and falls back to asking", () => {
        const { vm, source, openUrl, onClose, message } = setup();
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        source.setActivities("@ana:x", [
            activity({ id: "voice", join: { kind: "voice", roomId: "!vc:x" } }),
            activity({ id: "link", join: { kind: "url", url: "steam://joinlobby/1/2" } }),
            activity({ id: "ask" }),
        ]);
        vm.join("voice");
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewRoom, room_id: "!vc:x" }));
        expect(onClose).toHaveBeenCalled();
        vm.join("link");
        expect(openUrl).toHaveBeenCalledWith("steam://joinlobby/1/2");
        vm.join("ask");
        expect(message).toHaveBeenCalled();
        vm.dispose();
    });

    it("offers to ask someone in the same call to stream their game, and follows the call", () => {
        const source = new InMemoryActivitySource({ now: () => NOW, ownUserId: () => "@me:x" });
        source.setActivities("@ana:x", [
            activity({ id: "music", kind: ActivityKind.Listening, name: "Spotify", join: undefined }),
            activity(),
        ]);
        let state: "ask" | "asked" | undefined;
        let notify = (): void => {};
        const streamRequests = {
            askState: vi.fn(() => state),
            ask: vi.fn(async () => true),
            subscribe: vi.fn((listener: () => void) => {
                notify = listener;
                return () => {};
            }),
        };
        const vm = new UserActivityViewModel({
            userId: "@ana:x",
            isMe: false,
            source,
            displayName: "Ana",
            message: vi.fn(),
            streamRequests,
        });
        // Not in a call together: no button.
        expect(vm.getSnapshot().activities.map((a) => a.stream)).toEqual([undefined, undefined]);

        state = "ask";
        notify();
        // Only the game, not the music.
        expect(vm.getSnapshot().activities.map((a) => [a.id, a.stream])).toEqual([
            ["a", "ask"],
            ["music", undefined],
        ]);
        vm.askToStream("music");
        expect(streamRequests.ask).not.toHaveBeenCalled();
        vm.askToStream("a");
        expect(streamRequests.ask).toHaveBeenCalledWith("@ana:x");

        state = "asked";
        notify();
        expect(vm.getSnapshot().activities[0].stream).toBe("asked");
    });

    it("opens only web links from buttons", () => {
        const { vm, openUrl } = setup();
        vm.openLink("javascript:alert(1)");
        expect(openUrl).not.toHaveBeenCalled();
        vm.openLink("https://example.org/");
        expect(openUrl).toHaveBeenCalledWith("https://example.org/");
        vm.dispose();
    });

    it("on your own profile, never offers to join yourself and says who sees it", () => {
        const { vm } = setup(true);
        const snapshot = vm.getSnapshot();
        expect(snapshot.isMe).toBe(true);
        expect(snapshot.activities.every((a) => a.join === undefined)).toBe(true);
        expect(snapshot.sharingSummary).toBeTruthy();
        expect(snapshot.paused).toBe(false);
        vm.dispose();
    });

    it("updates your own profile when sharing is paused", () => {
        const { vm, source } = setup(true);
        source.setPrivacy({ pausedUntil: NOW + 1000 });
        expect(vm.getSnapshot().paused).toBe(true);
        vm.dispose();
    });

    it("removes and clears only your own history", () => {
        const other = setup(false);
        other.vm.removeRecent("recent-cs2");
        other.vm.clearRecent();
        expect(other.source.getRecent("@ana:x")).toHaveLength(5);
        other.vm.dispose();

        const mine = setup(true);
        mine.vm.removeRecent("recent-cs2");
        expect(mine.vm.getSnapshot().recent).toHaveLength(4);
        mine.vm.clearRecent();
        expect(mine.vm.getSnapshot().recent).toEqual([]);
        mine.vm.dispose();
    });

    it("reports a wrong detection of your own game and opens the privacy page", () => {
        const { vm, source, openPrivacySettings, onClose } = setup(true);
        const report = vi.spyOn(source, "reportDetection");
        vm.reportDetection("a");
        expect(report).toHaveBeenCalledWith("a");
        vm.openPrivacySettings();
        expect(onClose).toHaveBeenCalled();
        expect(openPrivacySettings).toHaveBeenCalled();
        vm.dispose();
    });

    it("shows favourite games from the profile and marks the one being played", () => {
        const { source } = setup();
        const playing = source.getActivities("@ana:x").find((a) => a.kind === ActivityKind.Playing)!.name;
        let games = [{ name: playing, id: "Q1" }, { name: "Hades" }];
        let notify = (): void => undefined;
        const vm = new UserActivityViewModel({
            userId: "@ana:x",
            isMe: false,
            source,
            displayName: "Ana",
            message: vi.fn(),
            favourites: () => games,
            subscribeFavourites: (listener) => {
                notify = listener;
                return () => undefined;
            },
            now: () => NOW,
        });
        expect(vm.getSnapshot().collection?.map((g) => [g.name, g.playing ?? false])).toEqual([
            [playing, true],
            ["Hades", false],
        ]);
        games = [];
        notify();
        expect(vm.getSnapshot().collection).toBeUndefined();
        vm.dispose();
    });
});
