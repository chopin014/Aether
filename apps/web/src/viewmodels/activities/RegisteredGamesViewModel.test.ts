/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";

import { InMemoryActivitySource } from "../../activities/presence/InMemoryActivitySource";
import { buildDemoGames } from "../../activities/presence/demoActivities";
import { RegisteredGamesViewModel } from "./RegisteredGamesViewModel";

const NOW = 1_800_000_000_000;

function setup(): { source: InMemoryActivitySource; vm: RegisteredGamesViewModel; openPrivacy: () => void } {
    const source = new InMemoryActivitySource({ now: () => NOW });
    const { games, candidates } = buildDemoGames(NOW);
    source.setRegisteredGames(games);
    source.setCandidates(candidates);
    source.setEnvironment({ detection: true, wayland: true, richPresence: false });
    const openPrivacy = vi.fn();
    const vm = new RegisteredGamesViewModel({ source, openPrivacySettings: openPrivacy });
    return { source, vm, openPrivacy };
}

describe("RegisteredGamesViewModel", () => {
    it("lists games with the one playing first and launchers in words", () => {
        const { vm } = setup();
        const snapshot = vm.getSnapshot();
        expect(snapshot.detection).toBe(true);
        expect(snapshot.wayland).toBe(true);
        expect(snapshot.current?.name).toBe("Deep Rock Galactic");
        expect(snapshot.games.map((g) => g.name)).toEqual([
            "Deep Rock Galactic",
            "Counter-Strike 2",
            "Fortnite",
            "osu!",
            "Celeste",
        ]);
        expect(snapshot.games.map((g) => g.platformLabel).slice(0, 4)).toEqual(["Proton", "Steam", "Heroic", "Lutris"]);
        expect(snapshot.candidates).toEqual([
            { pid: 4242, name: "Balatro.exe", exePath: "/home/me/Games/balatro/Balatro.exe", platformLabel: "Wine" },
        ]);
        vm.dispose();
    });

    it("saves per-game choices", () => {
        const { vm } = setup();
        vm.setSharing("steam:730", false);
        vm.rename("steam:730", "  CS2  ");
        vm.rename("steam:730", "   ");
        vm.setHideFromHistory("steam:730", true);
        expect(vm.getSnapshot().games.find((g) => g.id === "steam:730")).toMatchObject({
            sharing: false,
            name: "CS2",
            hideFromHistory: true,
        });
        vm.remove("steam:730");
        expect(vm.getSnapshot().games.some((g) => g.id === "steam:730")).toBe(false);
        vm.dispose();
    });

    it("adds a running program and reports a wrong detection", () => {
        const { vm, source, openPrivacy } = setup();
        const report = vi.spyOn(source, "reportDetection");
        vm.addCandidate(4242, "Balatro");
        expect(vm.getSnapshot().games.some((g) => g.name === "Balatro" && g.addedByUser)).toBe(true);
        expect(vm.getSnapshot().candidates).toEqual([]);
        vm.report("steam:548430");
        expect(report).toHaveBeenCalledWith("steam:548430");
        vm.openPrivacySettings();
        expect(openPrivacy).toHaveBeenCalled();
        vm.dispose();
    });

    it("says when detection is not available here", () => {
        const source = new InMemoryActivitySource();
        const vm = new RegisteredGamesViewModel({ source });
        expect(vm.getSnapshot()).toMatchObject({ detection: false, games: [], current: undefined });
        vm.dispose();
    });
});
