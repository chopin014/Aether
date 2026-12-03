/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { InMemoryActivitySource } from "../../activities/presence/InMemoryActivitySource";
import { ActivityKind, type UserActivity } from "../../activities/presence/UserActivity";
import SettingsStore from "../../settings/SettingsStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { ActiveNowViewModel, type ActiveNowVoice } from "./ActiveNowViewModel";

const NOW = Date.now();

function activity(name: string, startedAt: number): UserActivity {
    return {
        id: name,
        kind: ActivityKind.Playing,
        name,
        startedAt,
        origin: "detected",
        updatedAt: NOW,
        expiresAt: NOW + 60_000,
    };
}

describe("ActiveNowViewModel", () => {
    let hidden: string[];
    let rooms: Record<string, string>;
    let voiceListeners: Set<() => void>;
    let voice: ActiveNowVoice;
    let source: InMemoryActivitySource;
    let client: MatrixClient;

    beforeEach(() => {
        hidden = [];
        vi.spyOn(SettingsStore, "getValue").mockImplementation((() => hidden) as never);
        vi.spyOn(SettingsStore, "watchSetting").mockReturnValue("ref");
        vi.spyOn(SettingsStore, "unwatchSetting").mockImplementation(() => {});
        vi.spyOn(SettingsStore, "setValue").mockImplementation(async (_name, _room, _level, value) => {
            hidden = value as string[];
        });
        rooms = {};
        voiceListeners = new Set();
        voice = {
            roomOf: (userId) => rooms[userId],
            subscribe: (listener) => {
                voiceListeners.add(listener);
                return () => voiceListeners.delete(listener);
            },
        };
        source = new InMemoryActivitySource();
        client = {
            isUserIgnored: (id: string) => id === "@ign:x",
            getUser: (id: string) => ({ userId: id, displayName: id.slice(1, 4) }),
            getRoom: (id: string) => ({
                roomId: id,
                name: "General",
                getJoinedMemberCount: () => 7,
                currentState: { getStateEvents: () => [] },
            }),
        } as unknown as MatrixClient;
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function create(friends: string[]): ActiveNowViewModel {
        return new ActiveNowViewModel({ client, source, voice, listFriends: () => new Set(friends) });
    }

    it("shows friends doing something, grouped by voice channel and then by game", () => {
        source.setActivities("@ana:x", [activity("VALORANT", NOW - 1000)]);
        source.setActivities("@bob:x", [activity("VALORANT", NOW - 2000)]);
        source.setActivities("@cid:x", [activity("Minecraft", NOW - 500)]);
        source.setActivities("@stranger:x", [activity("Minecraft", NOW)]);
        source.setActivities("@ign:x", [activity("Minecraft", NOW)]);
        rooms["@dan:x"] = "!vc:x";
        rooms["@eve:x"] = "!vc:x";
        const vm = create(["@ana:x", "@bob:x", "@cid:x", "@dan:x", "@eve:x", "@idle:x", "@ign:x"]);
        const { cards } = vm.getSnapshot();
        // Two-person groups first, voice before a game; then single people.
        expect(cards.map((card) => card.id)).toEqual(["voice:!vc:x", "activity:0:valorant", "activity:0:minecraft"]);
        expect(cards[0].voice).toEqual({ roomId: "!vc:x", channelName: "General", spaceName: undefined, count: 7 });
        expect(cards[1].people.map((p) => p.userId)).toEqual(["@ana:x", "@bob:x"]);
        expect(cards[1].activity?.name).toBe("VALORANT");
        vm.dispose();
    });

    it("follows voice changes", () => {
        const vm = create(["@dan:x"]);
        expect(vm.getSnapshot().cards).toEqual([]);
        rooms["@dan:x"] = "!vc:x";
        voiceListeners.forEach((listener) => listener());
        expect(vm.getSnapshot().cards).toHaveLength(1);
        vm.dispose();
    });

    it("hides a friend from Active Now on this device", () => {
        source.setActivities("@ana:x", [activity("VALORANT", NOW)]);
        const vm = create(["@ana:x"]);
        vm.hidePerson("@ana:x");
        expect(hidden).toEqual(["@ana:x"]);
        vm.hidePerson("@ana:x");
        expect(SettingsStore.setValue).toHaveBeenCalledTimes(1);
        vm.dispose();
        expect(create(["@ana:x"]).getSnapshot().cards).toEqual([]);
    });

    it("opens a profile and joins a voice channel", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        const vm = create([]);
        vm.openProfile("@ana:x");
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewUser }));
        vm.joinVoice("!vc:x");
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewRoom, room_id: "!vc:x" }));
        vm.dispose();
    });
});
