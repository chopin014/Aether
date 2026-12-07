/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom
// oxlint-disable-next-line no-restricted-imports
import { EventEmitter } from "events";
import type { DesktopActivitiesState } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InMemoryActivitySource } from "../../activities/presence/InMemoryActivitySource";
import { CallEvent, ElementCall } from "../../models/Call";
import { CallStoreEvent } from "../../stores/CallStore";
import { ActivityPanelViewModel, RECENT_GAME_MS } from "./ActivityPanelViewModel";

const factorio = {
    key: "Q16972008",
    gameId: "Q16972008",
    name: "Factorio",
    pid: 11,
    exePath: "/f",
    startedAt: 1000,
    platform: "steam" as const,
    source: "launcher-env" as const,
};
const state = (games = [factorio]): DesktopActivitiesState => ({
    games,
    candidates: [],
    richPresence: [],
    media: null,
    environment: { platform: "linux", detection: true, wayland: false, richPresence: true, media: true, knownGames: 1 },
});

function fakeCall(sharing = false) {
    const call = Object.create(ElementCall.prototype) as ElementCall;
    const emitter = new EventEmitter();
    const screenShare = { available: true, sharing };
    // screenShare is a getter on the class, so the fake defines its own.
    Object.defineProperty(call, "screenShare", { get: () => screenShare });
    Object.assign(call, {
        on: (e: string, l: () => void) => emitter.on(e, l),
        off: (e: string, l: () => void) => emitter.off(e, l),
        toggleScreenShare: vi.fn(async () => {
            screenShare.sharing = !screenShare.sharing;
            emitter.emit(CallEvent.ScreenShare);
        }),
    });
    return call as ElementCall & { toggleScreenShare: ReturnType<typeof vi.fn> };
}

describe("ActivityPanelViewModel", () => {
    let listener: ((s: DesktopActivitiesState) => void) | undefined;
    let now: number;
    const prepareStream = vi.fn(async () => ({ sourceId: "window:1:0", name: "Factorio" }));
    const cancelStream = vi.fn(async () => {});

    beforeEach(() => {
        vi.useFakeTimers();
        now = 10_000;
        prepareStream.mockClear();
        cancelStream.mockClear();
    });
    afterEach(() => vi.useRealTimers());

    function setup(calls: ElementCall[] = []) {
        const store = Object.assign(new EventEmitter(), { connectedCalls: new Set(calls) });
        const source = new InMemoryActivitySource();
        const vm = new ActivityPanelViewModel({
            desktop: {
                getState: async () => null,
                onState: (l) => {
                    listener = l;
                    return () => (listener = undefined);
                },
                prepareStream,
                cancelStream,
            },
            source,
            callStore: store as never,
            openPrivacy: vi.fn(),
            now: () => now,
        });
        return { vm, store, source };
    }

    it("asks to join voice first, then streams the game window with one click", async () => {
        const { vm, store } = setup();
        listener!(state());
        expect(vm.getSnapshot()).toMatchObject({
            game: { name: "Factorio", running: true },
            stream: "join_voice",
            notSharing: false,
        });

        const call = fakeCall();
        store.connectedCalls.add(call);
        store.emit(CallStoreEvent.ConnectedCalls);
        expect(vm.getSnapshot().stream).toBe("available");

        vm.stream();
        await vi.waitFor(() => expect(call.toggleScreenShare).toHaveBeenCalled());
        expect(prepareStream).toHaveBeenCalledWith(11);
        expect(prepareStream.mock.invocationCallOrder[0]).toBeLessThan(
            call.toggleScreenShare.mock.invocationCallOrder[0],
        );
        await vi.waitFor(() => expect(vm.getSnapshot()).toMatchObject({ stream: "streaming", busy: false }));

        vm.stopStream();
        await vi.waitFor(() => expect(vm.getSnapshot().stream).toBe("available"));
        vm.dispose();
    });

    it("forgets the prepared window when the share does not start", async () => {
        const call = fakeCall();
        call.toggleScreenShare.mockRejectedValueOnce(new Error("cancelled"));
        const { vm } = setup([call]);
        listener!(state());
        vm.stream();
        await vi.waitFor(() => expect(cancelStream).toHaveBeenCalled());
        expect(vm.getSnapshot().busy).toBe(false);
        vm.dispose();
    });

    it("keeps the prepared window for the share it started", async () => {
        const { vm } = setup([fakeCall()]);
        listener!(state());
        vm.stream();
        await vi.waitFor(() => expect(vm.getSnapshot()).toMatchObject({ stream: "streaming", busy: false }));
        expect(cancelStream).not.toHaveBeenCalled();
        vm.dispose();
    });

    it("keeps a closed game for five minutes without a stream button", () => {
        const { vm } = setup([fakeCall()]);
        listener!(state());
        listener!(state([]));
        expect(vm.getSnapshot()).toMatchObject({ game: { name: "Factorio", running: false }, stream: "hidden" });
        now += RECENT_GAME_MS;
        vi.advanceTimersByTime(RECENT_GAME_MS);
        expect(vm.getSnapshot().game).toBeNull();
        vm.dispose();
    });

    it("says the game is not shared when sharing is off or paused", () => {
        const { vm, source } = setup();
        listener!(state());
        source.setPrivacy({ pausedUntil: now + 60_000 });
        expect(vm.getSnapshot().notSharing).toBe(true);
        source.setPrivacy({ pausedUntil: undefined, sharing: false });
        expect(vm.getSnapshot().notSharing).toBe(true);
        source.setPrivacy({ sharing: true });
        expect(vm.getSnapshot().notSharing).toBe(false);
        vm.dispose();
    });
});
