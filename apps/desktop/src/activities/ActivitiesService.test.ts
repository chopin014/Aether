/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { DesktopActivitiesConfig, DesktopActivitiesState } from "shared-types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ActivitiesService, type ActivitiesPlatform } from "./ActivitiesService.js";
import { GameIndex } from "./GameIndex.js";
import type { RichPresenceActivity } from "./RichPresenceServer.js";
import type { ProcessInfo } from "./types.js";

const index = new GameIndex({
    v: 1,
    built: "2026-12-04",
    games: [
        ["Q16972008", "Factorio", 1],
        ["Q2", "Hades", 1],
    ],
    exe: {},
    sku: { steam: { "427520": 0 } },
    nonGames: [],
    exclusions: { executables: [], patterns: [] },
});

const ON: DesktopActivitiesConfig = {
    enabled: true,
    richPresence: true,
    media: true,
    overrides: { added: {}, renamed: {}, disabled: [] },
};
const factorio: ProcessInfo = {
    pid: 11,
    exePath: "/s/steamapps/common/Factorio/bin/x64/factorio",
    args: [],
    startedAt: 5,
    env: { SteamAppId: "427520" },
};

function setup(processes: ProcessInfo[] = [factorio]) {
    let presence: ((id: number, a: RichPresenceActivity | null) => void) | undefined;
    const stopPresence = vi.fn(async () => undefined);
    const platform: ActivitiesPlatform = {
        platform: "linux",
        wayland: true,
        createScanner: async () => ({ scan: async () => processes }),
        loadIndex: vi.fn(async () => index),
        startRichPresence: vi.fn(async (onActivity) => {
            presence = onActivity;
            return stopPresence;
        }),
        readMedia: vi.fn(async () => ({ player: "spotify", playerName: "Spotify", title: "Song", startedAt: 1 })),
    };
    const states: DesktopActivitiesState[] = [];
    const service = new ActivitiesService(platform, (s) => states.push(s), 60_000);
    return { service, platform, states, stopPresence, presence: () => presence! };
}

describe("ActivitiesService", () => {
    let service: ActivitiesService | undefined;
    afterEach(async () => {
        await service?.stop();
    });

    it("detects on start and emits games, music and the environment", async () => {
        const t = setup();
        service = t.service;
        await t.service.configure(ON);
        expect(t.states.at(-1)).toMatchObject({
            games: [{ key: "Q16972008", name: "Factorio", pid: 11 }],
            media: { title: "Song" },
            environment: { detection: true, wayland: true, richPresence: true, media: true, knownGames: 2 },
        });
    });

    it("names Rich Presence after the game running under the same process", async () => {
        const t = setup();
        service = t.service;
        await t.service.configure(ON);
        t.presence()(1, { clientId: "c", pid: 11, type: 0, details: "Building the factory" });
        await vi.waitFor(() =>
            expect(t.states.at(-1)?.richPresence).toEqual([
                {
                    connectionId: 1,
                    clientId: "c",
                    pid: 11,
                    type: 0,
                    details: "Building the factory",
                    name: "Factorio",
                    gameKey: "Q16972008",
                },
            ]),
        );
        t.presence()(1, null);
        await vi.waitFor(() => expect(t.states.at(-1)?.richPresence).toEqual([]));
    });

    it("leaves Rich Presence from another process unattached, even with one game running", async () => {
        const t = setup();
        service = t.service;
        await t.service.configure(ON);
        t.presence()(1, { clientId: "c", pid: 99, type: 0, name: "Music app" });
        t.presence()(2, { clientId: "d", type: 0, name: "Editor" });
        await vi.waitFor(() =>
            expect(t.states.at(-1)?.richPresence).toEqual([
                { connectionId: 1, clientId: "c", pid: 99, type: 0, name: "Music app" },
                { connectionId: 2, clientId: "d", type: 0, name: "Editor" },
            ]),
        );
    });

    it("stops everything and clears the state when detection is turned off", async () => {
        const t = setup();
        service = t.service;
        await t.service.configure(ON);
        await t.service.configure({ ...ON, enabled: false });
        expect(t.stopPresence).toHaveBeenCalled();
        expect(t.states.at(-1)).toMatchObject({
            games: [],
            richPresence: [],
            media: null,
            environment: { detection: false },
        });
    });

    it("applies overrides and only emits when something changed", async () => {
        const t = setup();
        service = t.service;
        await t.service.configure(ON);
        const count = t.states.length;
        await t.service.tick();
        expect(t.states.length).toBe(count);
        await t.service.configure({
            ...ON,
            overrides: { added: {}, renamed: { Q16972008: "Factorio (modded)" }, disabled: [] },
        });
        expect(t.states.at(-1)?.games[0].name).toBe("Factorio (modded)");
    });

    it("searches the game list and still works without one", async () => {
        const t = setup();
        service = t.service;
        expect(await t.service.search("hades", 5)).toEqual([{ id: "Q2", name: "Hades", popular: true }]);

        const bare = setup();
        vi.mocked(bare.platform.loadIndex).mockRejectedValue(new Error("missing"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await bare.service.configure(ON);
        expect(bare.states.at(-1)?.games).toEqual([
            expect.objectContaining({ key: "steam:427520", name: "Steam app 427520" }),
        ]);
        expect(bare.states.at(-1)?.environment.knownGames).toBe(0);
        await bare.service.stop();
    });
});
