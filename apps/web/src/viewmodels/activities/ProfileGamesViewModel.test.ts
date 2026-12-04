/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { InMemoryActivitySource } from "../../activities/presence/InMemoryActivitySource";
import { ActivityKind } from "../../activities/presence/UserActivity";
import { EMPTY_RICH_PROFILE, type RichProfile } from "../../profile/richProfile";
import { ProfileGamesViewModel } from "./ProfileGamesViewModel";

vi.mock("../../customisations/Media", () => ({
    mediaFromMxc: (mxc: string) => ({
        getThumbnailHttp: (w: number, h: number) => `https://hs.example/thumb/${mxc.slice(6)}?w=${w}&h=${h}`,
        getSquareThumbnailHttp: (size: number) => `https://hs.example/thumb/${mxc.slice(6)}?s=${size}`,
    }),
}));

const NOW = 1_800_000_000_000;
const ANA = "@ana:x";
const ME = "@me:x";

function setup(ana: Partial<RichProfile>, me: Partial<RichProfile> = {}) {
    const profiles = new Map<string, RichProfile>([
        [ANA, { ...EMPTY_RICH_PROFILE, ...ana }],
        [ME, { ...EMPTY_RICH_PROFILE, ...me }],
    ]);
    const listeners = new Map<string, () => void>();
    const store = {
        get: (userId: string) => profiles.get(userId),
        subscribe: (userId: string, listener: () => void) => {
            listeners.set(userId, listener);
            return () => listeners.delete(userId);
        },
    };
    const source = new InMemoryActivitySource({ now: () => NOW, ownUserId: () => ME });
    const vm = new ProfileGamesViewModel({ userId: ANA, viewerId: ME, profiles: store, source });
    return { vm, source, profiles, listeners };
}

describe("ProfileGamesViewModel", () => {
    it("shows each list with covers from Matrix media, comments and tags", () => {
        const { vm } = setup({
            favouriteGame: { name: "Hades", cover: "mxc://hs/cover", comment: "One more run", tags: ["obsessed"] },
            rotation: [{ name: "Factorio", mxc: "mxc://hs/icon" }],
            games: [{ name: "Celeste" }],
            wantToPlay: [{ name: "Silksong", id: "Q1" }],
        });
        const snapshot = vm.getSnapshot();
        expect(snapshot.favourite).toEqual({
            key: "0:name:hades",
            name: "Hades",
            coverUrl: "https://hs.example/thumb/hs/cover?w=208&h=312",
            comment: "One more run",
            tags: ["obsessed"],
        });
        expect(snapshot.rotation[0]).toMatchObject({ name: "Factorio", iconUrl: expect.stringContaining("hs/icon") });
        expect(snapshot.liked.map((g) => g.name)).toEqual(["Celeste"]);
        expect(snapshot.wantToPlay).toEqual([{ key: "0:Q1", name: "Silksong" }]);
    });

    it("marks games the viewer has in the same list, and the favourite if it is anywhere on theirs", () => {
        const { vm } = setup(
            {
                favouriteGame: { name: "Hades" },
                games: [{ name: "Celeste" }, { name: "Tetris" }],
                wantToPlay: [{ name: "Silksong", id: "Q1" }],
            },
            {
                games: [{ name: "hades" }, { name: "CELESTE" }],
                wantToPlay: [{ name: "Hollow Knight: Silksong", id: "Q1" }],
            },
        );
        const snapshot = vm.getSnapshot();
        expect(snapshot.favourite?.inCommon).toBe(true);
        expect(snapshot.liked.map((g) => !!g.inCommon)).toEqual([true, false]);
        expect(snapshot.wantToPlay[0].inCommon).toBe(true);
    });

    it("marks the game being played and follows profile and activity changes", () => {
        const { vm, source, profiles, listeners } = setup({ games: [{ name: "Factorio", id: "Q16972008" }] });
        expect(vm.getSnapshot().liked[0].playing).toBeUndefined();
        source.setActivities(ANA, [
            {
                id: "a",
                kind: ActivityKind.Playing,
                name: "Factorio",
                game: { id: "Q16972008" },
                origin: "detected",
                updatedAt: NOW,
                expiresAt: NOW + 60_000,
            },
        ]);
        expect(vm.getSnapshot().liked[0].playing).toBe(true);
        profiles.set(ANA, { ...EMPTY_RICH_PROFILE, wantToPlay: [{ name: "Hades" }] });
        listeners.get(ANA)!();
        expect(vm.getSnapshot()).toEqual({
            rotation: [],
            liked: [],
            wantToPlay: [{ key: "0:name:hades", name: "Hades" }],
        });
        vm.dispose();
        expect(listeners.size).toBe(0);
    });
});
