import { describe, expect, it, vi } from "vitest";

import { ACTIVITY_PRIVACY_STORAGE_KEY, InMemoryActivitySource } from "./InMemoryActivitySource";
import { OWN_SETTINGS_CHANGED } from "./ActivitySource";
import { DEFAULT_ACTIVITY_PRIVACY } from "./ActivityPrivacy";
import { buildDemoGames, buildDemoRecent, loadDemoActivities } from "./demoActivities";
import { ActivityKind, type UserActivity } from "./UserActivity";

const NOW = 1_800_000_000_000;

function activity(change: Partial<UserActivity> = {}): UserActivity {
    return {
        id: "a",
        kind: ActivityKind.Playing,
        name: "Minecraft",
        origin: "detected",
        updatedAt: NOW,
        expiresAt: NOW + 1000,
        ...change,
    };
}

function memoryStorage(initial: Record<string, string> = {}): Pick<Storage, "getItem" | "setItem"> {
    const data = { ...initial };
    return {
        getItem: (key) => data[key] ?? null,
        setItem: (key, value) => {
            data[key] = value;
        },
    };
}

describe("InMemoryActivitySource", () => {
    it("returns fresh activities and drops expired ones", () => {
        let now = NOW;
        const source = new InMemoryActivitySource({ now: () => now });
        source.setActivities("@a:x", [activity()]);
        expect(source.getActivities("@a:x")).toHaveLength(1);
        expect(source.getActiveUserIds()).toEqual(["@a:x"]);
        now = NOW + 1000;
        expect(source.getActivities("@a:x")).toHaveLength(0);
        expect(source.getActiveUserIds()).toEqual([]);
    });

    it("tells listeners whose activity changed", () => {
        const source = new InMemoryActivitySource({ now: () => NOW });
        const listener = vi.fn();
        const unsubscribe = source.subscribe(listener);
        source.setActivities("@a:x", [activity()]);
        expect(listener).toHaveBeenLastCalledWith(["@a:x"]);
        source.setPrivacy({ sharing: false });
        expect(listener).toHaveBeenLastCalledWith([OWN_SETTINGS_CHANGED]);
        unsubscribe();
        source.setActivities("@a:x", []);
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it("keeps privacy choices in storage and fills in settings added later", () => {
        const storage = memoryStorage({
            [ACTIVITY_PRIVACY_STORAGE_KEY]: JSON.stringify({ audience: "friends", kinds: { listening: false } }),
        });
        const source = new InMemoryActivitySource({ storage });
        expect(source.getPrivacy().audience).toBe("friends");
        expect(source.getPrivacy().kinds).toEqual({ ...DEFAULT_ACTIVITY_PRIVACY.kinds, listening: false });
        expect(source.getPrivacy().showDetails).toBe(true);
        source.setPrivacy({ showDetails: false });
        expect(JSON.parse(storage.getItem(ACTIVITY_PRIVACY_STORAGE_KEY)!).showDetails).toBe(false);
    });

    it("shares music only once the person turns it on", () => {
        // Saved by a version that shared music by default.
        const storage = memoryStorage({
            [ACTIVITY_PRIVACY_STORAGE_KEY]: JSON.stringify({
                kinds: { ...DEFAULT_ACTIVITY_PRIVACY.kinds, listening: true },
            }),
        });
        const source = new InMemoryActivitySource({ storage });
        expect(source.getPrivacy().kinds.listening).toBe(false);
        source.setPrivacy({ kinds: { ...source.getPrivacy().kinds, listening: true } });
        expect(new InMemoryActivitySource({ storage }).getPrivacy().kinds.listening).toBe(true);
    });

    it("falls back to the defaults when storage is broken", () => {
        const storage = {
            getItem: () => "{not json",
            setItem: () => {
                throw new Error("full");
            },
        };
        const source = new InMemoryActivitySource({ storage });
        expect(source.getPrivacy()).toEqual(DEFAULT_ACTIVITY_PRIVACY);
        expect(() => source.setPrivacy({ sharing: false })).not.toThrow();
        expect(source.getPrivacy().sharing).toBe(false);
    });

    it("changes, adds and removes games", () => {
        const source = new InMemoryActivitySource({ now: () => NOW });
        const { games, candidates } = buildDemoGames(NOW);
        source.setRegisteredGames(games);
        source.setCandidates(candidates);
        source.updateGame("steam:730", { name: "CS2", sharing: false });
        expect(source.getRegisteredGames().find((g) => g.id === "steam:730")).toMatchObject({
            name: "CS2",
            sharing: false,
        });
        source.addCandidate(4242, "  Balatro  ");
        expect(source.getRegisteredGames()[0]).toMatchObject({ name: "Balatro", addedByUser: true, playing: true });
        expect(source.getCandidates()).toEqual([]);
        source.addCandidate(999);
        source.removeGame("steam:730");
        expect(source.getRegisteredGames().some((g) => g.id === "steam:730")).toBe(false);
    });

    it("only removes the signed-in person's history", () => {
        const source = new InMemoryActivitySource({ now: () => NOW, ownUserId: () => "@me:x" });
        source.setRecent("@me:x", buildDemoRecent(NOW));
        source.setRecent("@other:x", buildDemoRecent(NOW));
        source.removeRecent("recent-cs2");
        expect(source.getRecent("@me:x")!.some((e) => e.id === "recent-cs2")).toBe(false);
        expect(source.getRecent("@other:x")!.some((e) => e.id === "recent-cs2")).toBe(true);
        source.removeRecent();
        expect(source.getRecent("@me:x")).toEqual([]);
        expect(source.getRecent("@other:x")).toHaveLength(5);
    });

    it("loads sample data for trying the screens", () => {
        const source = new InMemoryActivitySource({ now: () => NOW });
        loadDemoActivities(source, ["@a:x", "@b:x"], NOW);
        expect(source.getActiveUserIds()).toEqual(["@a:x", "@b:x"]);
        expect(source.getRecent("@a:x")).toHaveLength(5);
        expect(source.environment()).toEqual({ detection: true, wayland: true, richPresence: true });
        source.clear();
        expect(source.getActiveUserIds()).toEqual([]);
    });
});
