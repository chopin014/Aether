/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
    JoinRule,
    Room,
    RoomEvent,
    RoomType,
    type IPublicRoomsChunkRoom,
    type IRoomDirectoryOptions,
    type MatrixClient,
} from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { CRAWLER, DiscoverViewModel, MIN_CRAWLED_MEMBERS, PAGE_SIZE, plainTopic } from "./DiscoverViewModel";
import { type DiscoverPreviewTarget } from "./DiscoverPreviewViewModel";
import { MatrixDispatcher } from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import SettingsStore from "../../settings/SettingsStore";
import SdkConfig from "../../SdkConfig";

/** The SDK does not export its directory response type. */
type IPublicRoomsResponse = Awaited<ReturnType<MatrixClient["publicRooms"]>>;
type RoomSummary = Awaited<ReturnType<MatrixClient["getRoomSummary"]>>;

function row(id: string, overrides: Partial<IPublicRoomsChunkRoom> = {}): IPublicRoomsChunkRoom {
    return {
        room_id: `!${id}:example.org`,
        name: id,
        num_joined_members: 100,
        world_readable: false,
        guest_can_join: false,
        join_rule: JoinRule.Public,
        room_type: RoomType.Space,
        ...overrides,
    };
}

function page(chunk: IPublicRoomsChunkRoom[], next_batch?: string): IPublicRoomsResponse {
    return { chunk, next_batch, total_room_count_estimate: chunk.length };
}

/** Lets the model's awaited directory requests settle. */
async function settle(): Promise<void> {
    for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** The directory a request went to; the homeserver's own has no `server`. */
function serverOf(options?: IRoomDirectoryOptions): string {
    return options?.server ?? "matrix.org";
}

describe("DiscoverViewModel", () => {
    let client: MatrixClient;
    let dispatcher: MatrixDispatcher;
    let promptForServer: ReturnType<typeof vi.fn<() => Promise<string | undefined>>>;
    let openPreview: Mock<(target: DiscoverPreviewTarget) => void>;
    let vm: DiscoverViewModel;
    let spaceStore: { setActiveSpace: Mock<(space: string, contextSwitch?: boolean, reopen?: boolean) => void> };
    let settings: Record<string, unknown>;
    /** What each directory answers, by server. Directories not listed answer with nothing. */
    let directories: Record<string, IPublicRoomsResponse | Error | (() => Promise<IPublicRoomsResponse>)>;

    function create(): DiscoverViewModel {
        return new DiscoverViewModel({ client, dispatcher, promptForServer, openPreview, spaceStore });
    }

    /** Servers asked in the last round of requests, in order. */
    function requestsTo(): string[] {
        return vi.mocked(client.publicRooms).mock.calls.map(([options]) => serverOf(options));
    }

    function names(): string[] {
        return vm.getSnapshot().entries.map((entry) => entry.name);
    }

    beforeEach(() => {
        client = stubClient();
        directories = {};
        client.publicRooms = vi.fn(async (options?: IRoomDirectoryOptions) => {
            const answer = directories[serverOf(options)];
            if (answer instanceof Error) throw answer;
            if (typeof answer === "function") return answer();
            return answer ?? page([]);
        });
        vi.mocked(client.isVersionSupported).mockResolvedValue(true);
        vi.mocked(client.getRoom).mockReturnValue(null);
        settings = {
            "room_directory_servers": ["added.example"],
            "discover_disabled_sources": [],
            "SpotlightSearch.showNsfwPublicRooms": false,
        };
        vi.spyOn(SettingsStore, "getValue").mockImplementation(
            ((name: string) => settings[name]) as typeof SettingsStore.getValue,
        );
        vi.spyOn(SettingsStore, "setValue").mockResolvedValue(undefined);
        // No featured communities or ban lists unless a test asks for them.
        SdkConfig.put({
            room_directory: { servers: ["configured.example", "matrix.org"], ban_lists: [] },
            discover: { featured: [] },
        });
        dispatcher = new MatrixDispatcher();
        promptForServer = vi.fn<() => Promise<string | undefined>>();
        openPreview = vi.fn();
        spaceStore = { setActiveSpace: vi.fn() };
        vm = create();
    });

    afterEach(() => {
        vm.dispose();
        vi.restoreAllMocks();
        vi.useRealTimers();
        SdkConfig.reset();
    });

    describe("sources", () => {
        it("reads the homeserver, configured and added directories, then the crawler, and loads nothing until shown", () => {
            expect(vm.getSnapshot().sources).toEqual([
                { id: "matrix.org", kind: "home", enabled: true },
                { id: "added.example", kind: "directory", enabled: true },
                { id: "configured.example", kind: "directory", enabled: true },
                { id: CRAWLER, kind: "crawler", enabled: true },
            ]);
            expect(client.publicRooms).not.toHaveBeenCalled();
        });

        it("remembers directories the user turned off", () => {
            settings.discover_disabled_sources = [CRAWLER];
            const next = create();
            expect(next.getSnapshot().sources.find((source) => source.id === CRAWLER)?.enabled).toBe(false);
            next.dispose();
        });

        it("turns a directory off, saves it, and lists without it", async () => {
            vm.start();
            await settle();
            vi.mocked(client.publicRooms).mockClear();
            vm.toggleSource("configured.example");
            await settle();
            expect(SettingsStore.setValue).toHaveBeenCalledWith("discover_disabled_sources", null, "account", [
                "configured.example",
            ]);
            expect(requestsTo()).toEqual(["matrix.org", "added.example", CRAWLER]);
        });

        it("adds a server the user names before the crawler, and turns a known one back on", async () => {
            promptForServer.mockResolvedValue("new.example");
            vm.addServer();
            await settle();
            expect(SettingsStore.setValue).toHaveBeenCalledWith("room_directory_servers", null, "account", [
                "added.example",
                "new.example",
            ]);
            expect(vm.getSnapshot().sources.map((source) => source.id)).toEqual([
                "matrix.org",
                "added.example",
                "configured.example",
                "new.example",
                CRAWLER,
            ]);
            expect(requestsTo()).toContain("new.example");

            vm.toggleSource(CRAWLER);
            promptForServer.mockResolvedValue(CRAWLER);
            vm.addServer();
            await settle();
            expect(vm.getSnapshot().sources.find((source) => source.id === CRAWLER)?.enabled).toBe(true);
        });

        it("does nothing when the user cancels adding a server", async () => {
            promptForServer.mockResolvedValue(undefined);
            vm.addServer();
            await settle();
            expect(SettingsStore.setValue).not.toHaveBeenCalled();
            expect(vm.getSnapshot().sources).toHaveLength(4);
        });
    });

    describe("listing", () => {
        it("reads every directory at once and orders the merged page by size while browsing", async () => {
            directories["matrix.org"] = page([row("home", { num_joined_members: 50 })]);
            directories["configured.example"] = page([row("big", { num_joined_members: 900 })]);
            directories[CRAWLER] = page([row("mid", { num_joined_members: 300 }), row("home")]);
            vm.start();
            expect(vm.getSnapshot().status).toBe("loading");
            await settle();
            expect(client.publicRooms).toHaveBeenCalledWith({
                limit: PAGE_SIZE,
                filter: { generic_search_term: undefined, room_types: [RoomType.Space] },
            });
            expect(client.publicRooms).toHaveBeenCalledWith(
                expect.objectContaining({ server: CRAWLER, limit: PAGE_SIZE }),
            );
            expect(vm.getSnapshot()).toMatchObject({ status: "ready", hasMore: false });
            // The crawler's copy of a room the homeserver also lists is left out.
            expect(names()).toEqual(["big", "mid", "home"]);
            vm.start();
            expect(client.publicRooms).toHaveBeenCalledTimes(4);
        });

        it("leaves small and unnamed crawled rooms out of browsing but not out of search", async () => {
            directories[CRAWLER] = page([
                row("tiny", { num_joined_members: MIN_CRAWLED_MEMBERS - 1 }),
                row("unnamed", { name: undefined, canonical_alias: "#unnamed:example.org" }),
                row("ok", { num_joined_members: MIN_CRAWLED_MEMBERS }),
            ]);
            directories["matrix.org"] = page([row("small home", { num_joined_members: 2 })]);
            vm.start();
            await settle();
            expect(names()).toEqual(["ok", "small home"]);

            vi.useFakeTimers();
            vm.setQuery("x");
            vi.advanceTimersByTime(300);
            vi.useRealTimers();
            await settle();
            expect(names()).toEqual(expect.arrayContaining(["tiny", "#unnamed:example.org", "ok"]));
        });

        it("takes turns between directories while searching", async () => {
            directories["matrix.org"] = page([
                row("h1", { num_joined_members: 1 }),
                row("h2", { num_joined_members: 1 }),
            ]);
            directories[CRAWLER] = page([row("c1"), row("c2")]);
            dispatcher.dispatch({ action: Action.ViewDiscover, query: "metal" }, true);
            await settle();
            expect(names()).toEqual(["h1", "c1", "h2", "c2"]);
            expect(
                vi.mocked(client.publicRooms).mock.calls.every(([o]) => o?.filter?.generic_search_term === "metal"),
            ).toBe(true);
        });

        it("searches one language through the crawler only", async () => {
            directories[CRAWLER] = page([row("Jogos")]);
            vm.start();
            await settle();
            vi.mocked(client.publicRooms).mockClear();
            vm.setQuery("jogos");
            vm.setLanguage("pt");
            await settle();
            expect(requestsTo()).toEqual([CRAWLER]);
            expect(vi.mocked(client.publicRooms).mock.lastCall?.[0]?.filter?.generic_search_term).toBe(
                "language:PT jogos",
            );
            expect(names()).toEqual(["Jogos"]);
            vm.setLanguage("pt");
            expect(client.publicRooms).toHaveBeenCalledTimes(1);
        });

        it("shows an empty listing for a language when the crawler is off", async () => {
            settings.discover_disabled_sources = [CRAWLER];
            vm.dispose();
            vm = create();
            vm.setLanguage("de");
            await settle();
            expect(client.publicRooms).not.toHaveBeenCalled();
            expect(vm.getSnapshot()).toMatchObject({ status: "ready", entries: [], hasMore: false });
        });

        it("keeps only the requested kind", async () => {
            directories["matrix.org"] = page([row("space"), row("room", { room_type: undefined })]);
            vm.start();
            await settle();
            expect(names()).toEqual(["space"]);

            vm.setSection("rooms");
            await settle();
            expect(vi.mocked(client.publicRooms).mock.lastCall?.[0]?.filter?.room_types).toEqual([null]);
            expect(names()).toEqual(["room"]);
            vm.setSection("rooms");
            expect(client.publicRooms).toHaveBeenCalledTimes(8);
        });

        it("leaves out the type filter on servers that do not support it", async () => {
            vi.mocked(client.isVersionSupported).mockResolvedValue(false);
            vi.mocked(client.doesServerSupportUnstableFeature).mockResolvedValue(false);
            vm.start();
            await settle();
            expect(client.publicRooms).toHaveBeenCalledWith({ limit: PAGE_SIZE });
        });

        it("hides blocked communities always, and adult ones unless the user allows them", async () => {
            directories["matrix.org"] = page([row("Loli Audios"), row("NSFW - Hentai"), row("Gardening")]);
            vm.start();
            await settle();
            expect(names()).toEqual(["Gardening"]);

            settings["SpotlightSearch.showNsfwPublicRooms"] = true;
            vm.retry();
            await settle();
            expect(names()).toEqual(["NSFW - Hentai", "Gardening"]);
        });

        it("shows avatars as thumbnails, plain topics, origin and joined state", async () => {
            directories["matrix.org"] = page([
                row("games", {
                    avatar_url: "mxc://example.org/avatar",
                    topic: "See [rules](https://x)",
                    canonical_alias: "#games:games.example",
                }),
            ]);
            const joined = new Room("!games:example.org", client, client.getSafeUserId());
            vi.spyOn(joined, "getMyMembership").mockReturnValue("join");
            vi.mocked(client.getRoom).mockReturnValue(joined);
            vm.start();
            await settle();
            expect(vm.getSnapshot().entries[0]).toMatchObject({
                avatarUrl: expect.stringContaining("example.org/avatar"),
                topic: "See rules",
                joined: true,
                origin: "games.example",
            });

            vi.spyOn(joined, "getMyMembership").mockReturnValue("leave");
            client.emit(RoomEvent.MyMembership, joined, "leave");
            expect(vm.getSnapshot().entries[0].joined).toBe(false);
        });

        it("searches after the user stops typing", async () => {
            vi.useFakeTimers();
            vm.start();
            await settle();
            vi.mocked(client.publicRooms).mockClear();
            vm.setQuery("me");
            vm.setQuery("metal ");
            expect(vm.getSnapshot().query).toBe("metal ");
            expect(client.publicRooms).not.toHaveBeenCalled();
            vi.advanceTimersByTime(300);
            await settle();
            expect(client.publicRooms).toHaveBeenCalledTimes(4);
            expect(vi.mocked(client.publicRooms).mock.lastCall?.[0]?.filter?.generic_search_term).toBe("metal");
        });

        it("pages each directory until it runs out", async () => {
            const home = vi.fn<() => Promise<IPublicRoomsResponse>>();
            home.mockResolvedValueOnce(page([row("a")], "home-2")).mockResolvedValueOnce(page([row("b")]));
            directories["matrix.org"] = home;
            directories[CRAWLER] = page([row("c")]);
            vm.start();
            await settle();
            expect(vm.getSnapshot()).toMatchObject({ hasMore: true });
            expect(names()).toEqual(["a", "c"]);
            vi.mocked(client.publicRooms).mockClear();
            vm.loadMore();
            expect(vm.getSnapshot().loadingMore).toBe(true);
            vm.loadMore();
            await settle();
            expect(client.publicRooms).toHaveBeenCalledTimes(1);
            expect(vi.mocked(client.publicRooms).mock.lastCall?.[0]).toMatchObject({ since: "home-2" });
            expect(vm.getSnapshot()).toMatchObject({ hasMore: false, loadingMore: false });
            expect(names()).toEqual(["a", "c", "b"]);
            vm.loadMore();
            expect(client.publicRooms).toHaveBeenCalledTimes(1);
        });

        it("filters by category and fetches further pages to fill a narrow one", async () => {
            const home = vi.fn<() => Promise<IPublicRoomsResponse>>();
            home.mockResolvedValueOnce(page([row("Linux Users"), row("Cooking")], "p2"))
                .mockResolvedValueOnce(page([row("Rust programming")], "p3"))
                .mockResolvedValueOnce(page([row("Garden")]));
            directories["matrix.org"] = home;
            vm.start();
            await settle();
            vm.setCategory("tech");
            expect(names()).toEqual(["Linux Users"]);
            await settle();
            expect(home).toHaveBeenCalledTimes(3);
            expect(names()).toEqual(["Linux Users", "Rust programming"]);
            vm.setCategory("home");
            expect(vm.getSnapshot().entries).toHaveLength(4);
        });

        it("shows the other directories when one fails or is slow", async () => {
            vi.useFakeTimers();
            directories["configured.example"] = new Error("offline");
            directories["added.example"] = () => new Promise(() => {});
            directories[CRAWLER] = page([row("crawled")]);
            vm.start();
            await vi.advanceTimersByTimeAsync(20_000);
            expect(vm.getSnapshot()).toMatchObject({ status: "ready", hasMore: false });
            expect(names()).toEqual(["crawled"]);
        });

        it("reports a listing where every directory failed, and retries", async () => {
            for (const id of ["matrix.org", "added.example", "configured.example", CRAWLER]) {
                directories[id] = new Error("offline");
            }
            vm.start();
            await settle();
            expect(vm.getSnapshot().status).toBe("error");
            directories = {};
            vm.retry();
            await settle();
            expect(vm.getSnapshot().status).toBe("ready");
        });

        it("drops responses for a listing the user has already left", async () => {
            let resolveFirst!: (response: IPublicRoomsResponse) => void;
            directories["matrix.org"] = () => new Promise((resolve) => (resolveFirst = resolve));
            vm.start();
            await settle();
            directories["matrix.org"] = page([row("room", { room_type: undefined })]);
            vm.setSection("rooms");
            await settle();
            resolveFirst(page([row("stale")]));
            await settle();
            expect(names()).toEqual(["room"]);
        });

        it("opens a request for a section and search", async () => {
            dispatcher.dispatch({ action: Action.ViewDiscover, section: "rooms", query: "linux" }, true);
            expect(vm.getSnapshot()).toMatchObject({ section: "rooms", query: "linux", status: "loading" });
            await settle();
            expect(vi.mocked(client.publicRooms).mock.lastCall?.[0]?.filter?.generic_search_term).toBe("linux");

            // Opening Discover again keeps the listing the user left.
            dispatcher.dispatch({ action: Action.ViewDiscover }, true);
            expect(client.publicRooms).toHaveBeenCalledTimes(4);
            dispatcher.dispatch({ action: Action.ViewDiscover, section: "spaces" }, true);
            expect(client.publicRooms).toHaveBeenCalledTimes(4);
            await settle();
            expect(client.publicRooms).toHaveBeenCalledTimes(8);
        });
    });

    describe("opening", () => {
        it("previews a community through the directory it came from and its address's server", async () => {
            directories["configured.example"] = page([row("games", { canonical_alias: "#games:alias.example" })]);
            vm.start();
            await settle();
            vm.open("!games:example.org");
            expect(openPreview).toHaveBeenCalledWith({
                room: expect.objectContaining({ room_id: "!games:example.org" }),
                entry: expect.objectContaining({ name: "games", origin: "alias.example" }),
                viaServers: ["configured.example", "alias.example"],
                fromCrawler: false,
            });
        });

        it("joins crawled communities through their own server, not the crawler", async () => {
            directories[CRAWLER] = page([row("games", { canonical_alias: "#games:alias.example" })]);
            vm.start();
            await settle();
            vm.open("!games:example.org");
            expect(openPreview).toHaveBeenCalledWith(
                expect.objectContaining({ viaServers: ["alias.example"], fromCrawler: true }),
            );
        });

        it("opens a joined server on its channels and a joined room directly", async () => {
            directories["matrix.org"] = page([row("games")]);
            const joined = new Room("!games:example.org", client, client.getSafeUserId());
            vi.spyOn(joined, "getMyMembership").mockReturnValue("join");
            vi.mocked(client.getRoom).mockReturnValue(joined);
            const dispatch = vi.spyOn(dispatcher, "dispatch");
            vm.start();
            await settle();
            vm.open("!games:example.org");
            expect(spaceStore.setActiveSpace).toHaveBeenCalledWith("!games:example.org", true, true);
            expect(dispatch).not.toHaveBeenCalled();

            directories["matrix.org"] = page([row("games", { room_type: undefined })]);
            vm.setSection("rooms");
            await settle();
            vm.open("!games:example.org");
            expect(dispatch).toHaveBeenCalledWith({
                action: Action.ViewRoom,
                room_id: "!games:example.org",
                metricsTrigger: "RoomDirectory",
            });
            expect(openPreview).not.toHaveBeenCalled();
        });

        it("ignores rooms it does not list", () => {
            vm.open("!unknown:example.org");
            expect(openPreview).not.toHaveBeenCalled();
        });
    });

    describe("featured", () => {
        function summary(id: string, overrides: Partial<RoomSummary> = {}): RoomSummary {
            return {
                room_id: `!${id}:example.org`,
                name: id,
                num_joined_members: 500,
                world_readable: true,
                guest_can_join: false,
                join_rule: JoinRule.Public,
                room_type: RoomType.Space,
                membership: undefined,
                ...overrides,
            } as RoomSummary;
        }

        beforeEach(() => {
            SdkConfig.put({
                room_directory: { servers: [], ban_lists: [] },
                discover: {
                    featured: [
                        { alias: "#games:fun.example", category: "gaming", language: "en" },
                        { alias: "#musica:fun.example", category: "music", language: "pt" },
                        { alias: "#club:fun.example", language: "en" },
                        { alias: "#secret:fun.example", language: "en" },
                        { alias: "#gone:fun.example", language: "en" },
                        { alias: "#room:fun.example", category: "tech", language: "en" },
                    ],
                },
            });
            const summaries: Record<string, RoomSummary> = {
                "#games:fun.example": summary("games"),
                "#musica:fun.example": summary("musica"),
                "#club:fun.example": summary("club", { join_rule: JoinRule.Knock }),
                "#secret:fun.example": summary("secret", { join_rule: JoinRule.Invite }),
                "#room:fun.example": summary("room", { room_type: undefined }),
            };
            vi.mocked(client.getRoomSummary).mockImplementation(async (alias: string) => {
                if (!summaries[alias]) throw new Error("not found");
                return summaries[alias];
            });
            vm.dispose();
            vm = create();
        });

        function featured(): string[] {
            return vm.getSnapshot().featured.map((entry) => entry.name);
        }

        it("looks up featured communities through their own servers and keeps those open to everyone", async () => {
            vm.start();
            await settle();
            expect(client.getRoomSummary).toHaveBeenCalledWith("#games:fun.example", ["fun.example"]);
            expect(featured()).toEqual(["games", "musica", "club"]);
            expect(vm.getSnapshot().featured[0]).toMatchObject({ language: "en", origin: "fun.example" });
        });

        it("narrows featured communities to the section, tab and language, and hides them while searching", async () => {
            vm.start();
            await settle();
            vm.setCategory("gaming");
            expect(featured()).toEqual(["games"]);
            vm.setCategory("home");
            vm.setLanguage("pt");
            expect(featured()).toEqual(["musica"]);
            vm.setLanguage("");
            vm.setSection("rooms");
            expect(featured()).toEqual(["room"]);
            vm.setQuery("anything");
            expect(featured()).toEqual([]);
        });

        it("keeps featured communities out of the main grid while browsing", async () => {
            directories["matrix.org"] = page([row("games"), row("other")]);
            vm.start();
            await settle();
            expect(names()).toEqual(["other"]);
        });

        it("previews a featured community with its language", async () => {
            vm.start();
            await settle();
            vm.open("!musica:example.org");
            expect(openPreview).toHaveBeenCalledWith(
                expect.objectContaining({
                    entry: expect.objectContaining({ name: "musica", language: "pt" }),
                    viaServers: ["fun.example"],
                    fromCrawler: false,
                }),
            );
        });
    });

    describe("ban lists", () => {
        const LIST = "#bans:policy.example";

        beforeEach(() => {
            SdkConfig.put({ room_directory: { servers: [], ban_lists: [LIST] }, discover: { featured: [] } });
            vi.mocked(client.getRoomIdForAlias).mockResolvedValue({ room_id: "!bans:policy.example", servers: [] });
            client.roomState = vi
                .fn()
                .mockResolvedValue([
                    { type: "m.policy.rule.server", content: { entity: "bad.example", recommendation: "m.ban" } },
                ]);
            directories["matrix.org"] = page([
                row("evil", { canonical_alias: "#evil:bad.example" }),
                row("fine", { canonical_alias: "#fine:good.example" }),
            ]);
        });

        it("offers lists the user has not joined without using them", async () => {
            vm.start();
            await settle();
            expect(vm.getSnapshot().banLists).toEqual([{ alias: LIST, inUse: false }]);
            expect(names()).toEqual(["evil", "fine"]);
        });

        it("joins a list, then hides what it bans", async () => {
            vm.start();
            await settle();
            const list = new Room("!bans:policy.example", client, client.getSafeUserId());
            vi.spyOn(list, "getMyMembership").mockReturnValue("join");
            vi.mocked(client.joinRoom).mockResolvedValue(list);
            vi.mocked(client.getRoom).mockImplementation((id) => (id === "!bans:policy.example" ? list : null));
            vm.followBanList(LIST);
            await settle();
            expect(client.joinRoom).toHaveBeenCalledWith(LIST);
            expect(vm.getSnapshot().banLists).toEqual([{ alias: LIST, inUse: true }]);
            expect(names()).toEqual(["fine"]);
        });

        it("keeps going when joining a list fails", async () => {
            vm.start();
            await settle();
            vi.mocked(client.joinRoom).mockRejectedValue(new Error("forbidden"));
            vm.followBanList(LIST);
            await settle();
            expect(vm.getSnapshot().banLists).toEqual([{ alias: LIST, inUse: false }]);
        });
    });
});

describe("plainTopic", () => {
    it("reduces Markdown, collapses whitespace and shortens long topics", () => {
        expect(plainTopic(undefined)).toBeUndefined();
        expect(plainTopic("  **Hi**\n\n[site](https://example.org) ")).toBe("Hi site");
        expect(plainTopic("***")).toBeUndefined();
        expect(plainTopic("a".repeat(300))).toBe(`${"a".repeat(280)}…`);
    });
});
