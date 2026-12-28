import { ClientEvent } from "matrix-js-sdk/src/matrix";
import type { DesktopActivitiesApi, DesktopActivitiesState } from "shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeFakeClient, makeFakeCrypto } from "../test/test-utils/aetherPresence";
import { ACTIVITY_SETTINGS_TYPE, MatrixActivitySource } from "./MatrixActivitySource";
import { OWN_SETTINGS_CHANGED } from "./presence/ActivitySource";
import { ActivityKind } from "./presence/UserActivity";

const ME = "@me:example.org";
const FRIEND = "@friend:example.org";

const running: DesktopActivitiesState = {
    games: [
        {
            key: "Q16972008",
            gameId: "Q16972008",
            name: "Factorio",
            pid: 11,
            exePath: "/s/steamapps/common/Factorio/bin/x64/factorio",
            startedAt: 1000,
            platform: "steam",
            source: "launcher-env",
            store: { distributor: "steam", id: "427520" },
        },
    ],
    candidates: [
        {
            pid: 20,
            key: "exe:0123456789abcdef",
            name: "indie",
            exePath: "/home/a/Games/Indie/indie",
            platform: "native",
        },
    ],
    richPresence: [],
    media: null,
    environment: { platform: "linux", detection: true, wayland: true, richPresence: true, media: true, knownGames: 9 },
};

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
    const map = new Map<string, string>();
    return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

function setup() {
    let listener: ((state: DesktopActivitiesState) => void) | undefined;
    const desktop = {
        configure: vi.fn(async () => undefined),
        getState: vi.fn(async () => null),
        onState: vi.fn((l: (state: DesktopActivitiesState) => void) => {
            listener = l;
            return () => (listener = undefined);
        }),
        searchGames: vi.fn(async () => []),
        gameIcon: vi.fn(async () => "data:image/png;base64,iVBORw0KGgo="),
        gameCover: vi.fn(async () => null),
        prepareStream: vi.fn(async () => null),
        cancelStream: vi.fn(async () => {}),
    } satisfies DesktopActivitiesApi;
    const accountData = new Map<string, unknown>();
    const crypto = makeFakeCrypto();
    const client = makeFakeClient({
        direct: { [FRIEND]: ["!dm"] },
        rooms: [{ id: "!dm", members: [ME, FRIEND] }],
        crypto,
    });
    Object.assign(client, {
        getAccountData: (type: string) =>
            type === "m.direct"
                ? { getContent: () => ({ [FRIEND]: ["!dm"] }) }
                : accountData.has(type)
                  ? { getContent: () => accountData.get(type) }
                  : undefined,
        setAccountData: vi.fn(async (type: string, content: unknown) => {
            accountData.set(type, content);
        }),
        uploadContent: vi.fn(async () => ({ content_uri: "mxc://example.org/icon" })),
    });
    const source = new MatrixActivitySource({ client, desktop, storage: memoryStorage(), now: () => 5000 });
    return { source, desktop, client, crypto, accountData, push: (state: DesktopActivitiesState) => listener?.(state) };
}

describe("MatrixActivitySource", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => ({ blob: async () => new Blob(["x"], { type: "image/png" }) })),
        );
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("does nothing until started", () => {
        const { desktop, crypto } = setup();
        expect(desktop.configure).not.toHaveBeenCalled();
        expect(desktop.onState).not.toHaveBeenCalled();
        expect(crypto.encryptToDeviceMessages).not.toHaveBeenCalled();
    });

    it("turns detection into the person's activity, sends it to friends and uploads the game icon once", async () => {
        const { source, desktop, crypto, client, push } = setup();
        source.start();
        expect(desktop.configure).toHaveBeenLastCalledWith(
            expect.objectContaining({ enabled: true, richPresence: true, media: false }),
        );
        push(running);
        expect(source.getActivities(ME)).toEqual([
            expect.objectContaining({ kind: ActivityKind.Playing, name: "Factorio", startedAt: 1000 }),
        ]);
        expect(source.getActiveUserIds()).toEqual([ME]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(client.uploadContent).toHaveBeenCalledTimes(1);
        expect(source.getActivities(ME)[0].game?.iconUrl).toBe("mxc://example.org/icon");
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalled();
        const payload = crypto.encryptToDeviceMessages.mock.calls.at(-1)![2] as { activities: { name: string }[] };
        expect(payload.activities.map((a) => a.name)).toEqual(["Factorio"]);
        push(running);
        await vi.advanceTimersByTimeAsync(2000);
        expect(client.uploadContent).toHaveBeenCalledTimes(1);
        await source.stop();
        expect(desktop.configure).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
    });

    it("offers a running game to stream only to someone who may see it being played", () => {
        const { source, push } = setup();
        source.start();
        push(running);
        expect(source.streamableGameFor(FRIEND)).toEqual({ key: "Q16972008", name: "Factorio", pid: 11 });
        // Someone who does not receive the activity cannot learn of the game by asking.
        expect(source.streamableGameFor("@stranger:example.org")).toBeUndefined();

        source.setPrivacy({ hiddenFrom: [FRIEND] });
        expect(source.streamableGameFor(FRIEND)).toBeUndefined();
        source.setPrivacy({ hiddenFrom: [], kinds: { ...source.getPrivacy().kinds, playing: false } });
        expect(source.streamableGameFor(FRIEND)).toBeUndefined();
        source.setPrivacy({ kinds: { ...source.getPrivacy().kinds, playing: true } });
        expect(source.streamableGameFor(FRIEND)).toEqual({ key: "Q16972008", name: "Factorio", pid: 11 });

        // Asked about one game, only that game counts.
        expect(source.streamableGameFor(FRIEND, "Q16972008")?.pid).toBe(11);
        expect(source.streamableGameFor(FRIEND, "Q1")).toBeUndefined();

        source.updateGame("Q16972008", { sharing: false });
        expect(source.streamableGameFor(FRIEND)).toBeUndefined();
    });

    it("saves choices in account data and hands detection changes to the desktop", async () => {
        const { source, desktop, client, push } = setup();
        source.start();
        push(running);
        source.addCandidate(20, "My Indie Game");
        source.updateGame("Q16972008", { name: "Factorio (modded)", sharing: false });
        await vi.advanceTimersByTimeAsync(0);
        expect(client.setAccountData).toHaveBeenLastCalledWith(ACTIVITY_SETTINGS_TYPE, {
            added: { "exe:0123456789abcdef": "My Indie Game" },
            games: { Q16972008: { name: "Factorio (modded)", sharing: false } },
        });
        expect(desktop.configure).toHaveBeenLastCalledWith(
            expect.objectContaining({
                overrides: {
                    added: { "exe:0123456789abcdef": "My Indie Game" },
                    renamed: { Q16972008: "Factorio (modded)" },
                    disabled: [],
                },
            }),
        );
        // Not shared any more: still a registered game, no longer an activity.
        expect(source.getActivities(ME)).toEqual([]);
        expect(source.getRegisteredGames().find((g) => g.id === "Q16972008")).toMatchObject({
            name: "Factorio (modded)",
            sharing: false,
            playing: true,
        });

        source.setPrivacy({ sharing: false });
        expect(desktop.configure).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
        await source.stop();
    });

    it("shares music only once the person turns it on, not because an older version saved it as shared", async () => {
        const { source, desktop, client, accountData } = setup();
        // Versions that shared music by default saved every kind whenever one was changed.
        accountData.set(ACTIVITY_SETTINGS_TYPE, {
            privacy: { kinds: { playing: true, listening: true, watching: false, streaming: true } },
        });
        source.start();
        client.emit(ClientEvent.AccountData, { getType: () => ACTIVITY_SETTINGS_TYPE });
        expect(source.getPrivacy().kinds).toEqual({
            playing: true,
            listening: false,
            watching: false,
            streaming: true,
        });
        expect(desktop.configure).toHaveBeenLastCalledWith(expect.objectContaining({ media: false }));

        source.setPrivacy({ kinds: { ...source.getPrivacy().kinds, listening: true } });
        await vi.advanceTimersByTimeAsync(0);
        expect(client.setAccountData).toHaveBeenLastCalledWith(ACTIVITY_SETTINGS_TYPE, {
            privacy: {
                kinds: { playing: true, listening: true, watching: false, streaming: true },
                listeningOptIn: true,
            },
        });
        expect(source.getPrivacy().kinds.listening).toBe(true);
        expect(desktop.configure).toHaveBeenLastCalledWith(expect.objectContaining({ media: true }));

        // An older version turning music off again is respected.
        accountData.set(ACTIVITY_SETTINGS_TYPE, {
            privacy: {
                kinds: { playing: true, listening: false, watching: false, streaming: true },
                listeningOptIn: true,
            },
        });
        client.emit(ClientEvent.AccountData, { getType: () => ACTIVITY_SETTINGS_TYPE });
        expect(source.getPrivacy().kinds.listening).toBe(false);
        await source.stop();
    });

    it("follows settings changed on another device", async () => {
        const { source, accountData, client, push } = setup();
        source.start();
        push(running);
        accountData.set(ACTIVITY_SETTINGS_TYPE, { games: { Q16972008: { sharing: false } } });
        client.emit(ClientEvent.AccountData, { getType: () => ACTIVITY_SETTINGS_TYPE });
        expect(source.getActivities(ME)).toEqual([]);
        await source.stop();
    });

    it("writes settings one at a time, newest last, and ignores echoes of older writes", async () => {
        const { source, accountData, client } = setup();
        const writes: { content: { privacy?: { sharing?: boolean } }; done: () => void }[] = [];
        client.setAccountData = vi.fn(
            (_type: string, content: unknown) =>
                new Promise<void>((resolve) =>
                    writes.push({
                        content: content as { privacy?: { sharing?: boolean } },
                        done: () => {
                            accountData.set(ACTIVITY_SETTINGS_TYPE, content);
                            resolve();
                        },
                    }),
                ),
        ) as unknown as typeof client.setAccountData;
        source.start();
        source.setPrivacy({ sharing: false });
        source.setPrivacy({ sharing: true });
        source.setPrivacy({ sharing: false });
        await vi.advanceTimersByTimeAsync(0);
        // Only the first write is in flight; the other two are merged into the next one.
        expect(writes.map((w) => w.content.privacy?.sharing)).toEqual([false]);
        writes[0].done();
        // The echo of the first write arrives while the newest is still unsaved: the newest choice stays.
        client.emit(ClientEvent.AccountData, { getType: () => ACTIVITY_SETTINGS_TYPE });
        await vi.advanceTimersByTimeAsync(0);
        expect(writes.map((w) => w.content.privacy?.sharing)).toEqual([false, false]);
        expect(source.getPrivacy().sharing).toBe(false);
        writes[1].done();
        await vi.advanceTimersByTimeAsync(0);
        expect(writes).toHaveLength(2);
        await source.stop();
    });

    it("says when settings could not be saved and keeps trying", async () => {
        const { source, client } = setup();
        const save = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
        client.setAccountData = save as unknown as typeof client.setAccountData;
        const changes = vi.fn();
        source.subscribe(changes);
        source.start();
        source.setPrivacy({ sharing: false });
        await vi.advanceTimersByTimeAsync(0);
        expect(source.settingsSaveFailed()).toBe(true);
        // The choice already applies here.
        expect(source.getPrivacy().sharing).toBe(false);
        changes.mockClear();
        await vi.advanceTimersByTimeAsync(5000);
        expect(save).toHaveBeenCalledTimes(2);
        expect(source.settingsSaveFailed()).toBe(false);
        expect(changes).toHaveBeenCalledWith([OWN_SETTINGS_CHANGED]);
        await source.stop();
    });

    it("keeps recent activity on this device and lets it be cleared", async () => {
        const { source, push } = setup();
        source.start();
        push(running);
        expect(source.getRecent(ME)?.map((e) => e.name)).toEqual(["Factorio"]);
        source.removeRecent();
        expect(source.getRecent(ME)).toEqual([]);
        source.setPrivacy({ keepHistory: false });
        expect(source.getRecent(ME)).toEqual([]);
        await source.stop();
    });

    it("records nothing while recent activity is off or sharing is paused", async () => {
        const { source, push } = setup();
        const stopped = { ...running, games: [] };
        source.start();
        source.setPrivacy({ keepHistory: false });
        push(running);
        push(stopped);
        // Turning it back on must not reveal what was played while it was off.
        source.setPrivacy({ keepHistory: true });
        expect(source.getRecent(ME)).toEqual([]);
        source.setPrivacy({ pausedUntil: 60_000 });
        push(running);
        push(stopped);
        source.setPrivacy({ pausedUntil: undefined });
        expect(source.getRecent(ME)).toEqual([]);
        await source.stop();
    });
});
