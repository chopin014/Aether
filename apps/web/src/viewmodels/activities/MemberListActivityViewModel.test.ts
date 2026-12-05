/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient, type Room, type RoomMember } from "matrix-js-sdk/src/matrix";

import { InMemoryActivitySource } from "../../activities/presence/InMemoryActivitySource";
import { ActivityKind, type UserActivity } from "../../activities/presence/UserActivity";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { MemberListActivityViewModel } from "./MemberListActivityViewModel";

const NOW = Date.now();

function activity(name: string, startedAt: number, kind = ActivityKind.Playing): UserActivity {
    return { id: name, kind, name, startedAt, origin: "detected", updatedAt: NOW, expiresAt: NOW + 60_000 };
}

function member(userId: string, membership = "join"): RoomMember {
    return { userId, membership, name: userId.slice(1, 4), getMxcAvatarUrl: () => undefined } as unknown as RoomMember;
}

describe("MemberListActivityViewModel", () => {
    let settings: Record<string, unknown>;
    let source: InMemoryActivitySource;
    let room: Room;
    let client: MatrixClient;

    beforeEach(() => {
        settings = {
            "Activities.memberListCollapsed": true,
            "Activities.memberListHiddenEverywhere": false,
            "Activities.memberListHiddenSpaces": [],
        };
        vi.spyOn(SettingsStore, "getValue").mockImplementation(((name: string) => settings[name]) as never);
        vi.spyOn(SettingsStore, "watchSetting").mockReturnValue("ref");
        vi.spyOn(SettingsStore, "unwatchSetting").mockImplementation(() => {});
        vi.spyOn(SettingsStore, "setValue").mockImplementation(async (name: string, _room, _level, value) => {
            settings[name] = value;
        });
        source = new InMemoryActivitySource();
        const members: Record<string, RoomMember> = {
            "@ana:x": member("@ana:x"),
            "@bob:x": member("@bob:x"),
            "@cid:x": member("@cid:x"),
            "@left:x": member("@left:x", "leave"),
            "@ign:x": member("@ign:x"),
        };
        room = { roomId: "!room:x", getMember: (id: string) => members[id] ?? null } as unknown as Room;
        client = { isUserIgnored: (id: string) => id === "@ign:x" } as unknown as MatrixClient;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function create(spaceId?: string): MemberListActivityViewModel {
        return new MemberListActivityViewModel({ client, room, spaceId, source, openPrivacySettings: vi.fn() });
    }

    it("groups members doing the same thing, biggest group first", () => {
        source.setActivities("@ana:x", [activity("VALORANT", NOW - 10_000)]);
        source.setActivities("@bob:x", [activity("VALORANT", NOW - 20_000)]);
        source.setActivities("@cid:x", [activity("Spotify", NOW - 5_000, ActivityKind.Listening)]);
        // People who left or are ignored, and people outside the channel, are never listed.
        source.setActivities("@left:x", [activity("VALORANT", NOW)]);
        source.setActivities("@ign:x", [activity("VALORANT", NOW)]);
        source.setActivities("@stranger:x", [activity("VALORANT", NOW)]);
        const vm = create();
        const { groups, peopleCount } = vm.getSnapshot();
        expect(peopleCount).toBe(3);
        expect(groups.map((g) => [g.name, g.people.map((p) => p.userId)])).toEqual([
            ["VALORANT", ["@bob:x", "@ana:x"]],
            ["Spotify", ["@cid:x"]],
        ]);
        expect(groups[1].kind).toBe("listening");
        vm.dispose();
    });

    it("updates when activity changes", () => {
        const vm = create();
        expect(vm.getSnapshot().groups).toEqual([]);
        source.setActivities("@ana:x", [activity("Minecraft", NOW)]);
        expect(vm.getSnapshot().groups[0].name).toBe("Minecraft");
        vm.dispose();
    });

    it("drops an activity when it expires without being confirmed", () => {
        vi.useFakeTimers({ now: NOW });
        try {
            source.setActivities("@ana:x", [{ ...activity("Minecraft", NOW), expiresAt: NOW + 1000 }]);
            const vm = create();
            expect(vm.getSnapshot().groups).toHaveLength(1);
            vi.advanceTimersByTime(1100);
            expect(vm.getSnapshot().groups).toHaveLength(0);
            vm.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it("collapses and expands, saving the choice on this device", () => {
        const vm = create();
        vm.toggleCollapsed();
        expect(vm.getSnapshot().collapsed).toBe(false);
        expect(SettingsStore.setValue).toHaveBeenCalledWith(
            "Activities.memberListCollapsed",
            null,
            SettingLevel.DEVICE,
            false,
        );
        vm.dispose();
    });

    it("hides in one Space or everywhere, and shows again", () => {
        const vm = create("!space:x");
        vm.hideHere();
        expect(vm.getSnapshot().hidden).toBe("here");
        expect(settings["Activities.memberListHiddenSpaces"]).toEqual(["!space:x"]);
        vm.show();
        expect(vm.getSnapshot().hidden).toBe(false);
        expect(settings["Activities.memberListHiddenSpaces"]).toEqual([]);
        vm.hideEverywhere();
        expect(vm.getSnapshot().hidden).toBe("everywhere");
        vm.show();
        expect(settings["Activities.memberListHiddenEverywhere"]).toBe(false);
        vm.dispose();
    });

    it("reads hidden state for this Space from settings", () => {
        settings["Activities.memberListHiddenSpaces"] = ["!space:x"];
        const vm = create("!space:x");
        expect(vm.getSnapshot().hidden).toBe("here");
        vm.dispose();
        const other = create("!other:x");
        expect(other.getSnapshot().hidden).toBe(false);
        other.dispose();
    });

    it("opens a member's profile", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        const vm = create();
        vm.openProfile("@ana:x");
        expect(dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewUser, member: room.getMember("@ana:x") }),
        );
        vm.openProfile("@nobody:x");
        expect(dispatch).toHaveBeenCalledTimes(1);
        vm.dispose();
    });
});
