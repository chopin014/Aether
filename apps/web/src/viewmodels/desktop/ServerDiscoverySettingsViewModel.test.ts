/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type Mock, type MockInstance, vi } from "vitest";
import {
    EventType,
    JoinRule,
    MatrixError,
    MatrixEvent,
    Room,
    RoomStateEvent,
    Visibility,
    type MatrixClient,
} from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import {
    CRAWL_COOLDOWN_MS,
    ServerDiscoverySettingsViewModel,
    canManageServerDiscovery,
} from "./ServerDiscoverySettingsViewModel";

const ROOM_ID = "!garden:matrix.org";
const NOINDEX = "(MRS-noindex:true-MRS)";
const CRAWL_KEY = "aether_crawler_asked_matrix.org";

describe("ServerDiscoverySettingsViewModel", () => {
    let client: MatrixClient;
    let space: Room;
    let onEditProfile: Mock<() => void>;
    let vm: ServerDiscoverySettingsViewModel | undefined;

    const state = (type: string, content: object, roomId = ROOM_ID): MatrixEvent =>
        new MatrixEvent({ type, state_key: "", room_id: roomId, sender: "@userId:matrix.org", content });

    /** Applies state to the Space and tells listeners, as sync would. */
    const setState = (type: string, content: object): void => {
        const event = state(type, content);
        space.currentState.setStateEvents([event]);
        client.emit(RoomStateEvent.Events, event, space.currentState, null);
    };

    const create = async (): Promise<ServerDiscoverySettingsViewModel> => {
        vm = new ServerDiscoverySettingsViewModel({ client, space, onEditProfile });
        await vi.waitFor(() => expect(vm!.getSnapshot().listing).not.toBe("checking"));
        return vm;
    };

    const listedAs = (visibility: Visibility): void => {
        vi.mocked(client.getRoomDirectoryVisibility).mockResolvedValue({ visibility });
    };

    beforeEach(() => {
        localStorage.clear();
        client = stubClient();
        onEditProfile = vi.fn<() => void>();
        Object.assign(client, {
            createAlias: vi.fn().mockResolvedValue({}),
            sendStateEvent: vi.fn().mockResolvedValue({}),
            setRoomDirectoryVisibility: vi.fn().mockResolvedValue({}),
            setRoomTopic: vi.fn().mockResolvedValue({}),
        });
        listedAs(Visibility.Public);
        space = new Room(ROOM_ID, client, "@userId:matrix.org");
        space.name = "Garden";
        space.currentState.setStateEvents([
            state(EventType.RoomJoinRules, { join_rule: JoinRule.Public }),
            state(EventType.RoomCanonicalAlias, { alias: "#garden:matrix.org" }),
            state(EventType.RoomAvatar, { url: "mxc://matrix.org/icon" }),
            state(EventType.RoomTopic, { topic: "Plants and more" }),
        ]);
    });

    afterEach(() => {
        vm?.dispose();
        vm = undefined;
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe("status", () => {
        it("shows a listed server that meets every check", async () => {
            const { getSnapshot } = await create();
            expect(client.getRoomDirectoryVisibility).toHaveBeenCalledWith(ROOM_ID);
            expect(getSnapshot()).toEqual({
                homeserver: "matrix.org",
                listing: "listed",
                directoryApplicationUrl: "https://matrix.org/homeserver/room-directory/",
                canEdit: true,
                address: "#garden:matrix.org",
                hasIcon: true,
                hasDescription: true,
                isPublic: true,
                hiddenFromCrawlers: false,
                crawlRequest: "idle",
                crawlCoolingDown: false,
            });
        });

        it("starts by checking the directory", () => {
            vm = new ServerDiscoverySettingsViewModel({ client, space, onEditProfile });
            expect(vm.getSnapshot().listing).toBe("checking");
        });

        it("shows an unlisted server", async () => {
            listedAs(Visibility.Private);
            expect((await create()).getSnapshot().listing).toBe("not_listed");
        });

        it("offers matrix.org's form only on matrix.org", async () => {
            vi.mocked(client.getDomain).mockReturnValue("example.org");
            const { getSnapshot } = await create();
            expect(getSnapshot().homeserver).toBe("example.org");
            expect(getSnapshot().directoryApplicationUrl).toBeUndefined();
        });

        it("says when the homeserver could not be asked, and asks again", async () => {
            vi.mocked(client.getRoomDirectoryVisibility).mockRejectedValueOnce(new Error("offline"));
            const model = await create();
            expect(model.getSnapshot().listing).toBe("unknown");

            await model.refresh();
            expect(model.getSnapshot().listing).toBe("listed");
        });

        it("shows what is missing", async () => {
            space = new Room(ROOM_ID, client, "@userId:matrix.org");
            space.currentState.setStateEvents([
                state(EventType.RoomJoinRules, { join_rule: JoinRule.Invite }),
                state(EventType.RoomTopic, { topic: `  ${NOINDEX} ` }),
            ]);
            expect((await create()).getSnapshot()).toMatchObject({
                address: undefined,
                hasIcon: false,
                hasDescription: false,
                isPublic: false,
                hiddenFromCrawlers: true,
            });
        });

        it("follows changes to the Space and ignores other rooms", async () => {
            const { getSnapshot } = await create();
            const other = state(EventType.RoomAvatar, {}, "!other:matrix.org");
            client.emit(RoomStateEvent.Events, other, space.currentState, null);
            expect(getSnapshot().hasIcon).toBe(true);

            setState(EventType.RoomAvatar, {});
            setState(EventType.RoomTopic, { topic: "" });
            expect(getSnapshot()).toMatchObject({ hasIcon: false, hasDescription: false });
        });

        it("stops listening once disposed", async () => {
            const model = await create();
            model.dispose();
            setState(EventType.RoomAvatar, {});
            expect(model.getSnapshot().hasIcon).toBe(true);
        });
    });

    describe("permissions", () => {
        it("lets people who may change the address manage discovery", () => {
            expect(canManageServerDiscovery(space, client)).toBe(true);
        });

        it("keeps changes from people without the power", async () => {
            space.currentState.setStateEvents([
                state(EventType.RoomPowerLevels, { users: { "@userId:matrix.org": 0 }, state_default: 50 }),
            ]);
            expect(canManageServerDiscovery(space, client)).toBe(false);
            expect((await create()).getSnapshot().canEdit).toBe(false);
        });

        it("updates when the person's power changes", async () => {
            const { getSnapshot } = await create();
            setState(EventType.RoomPowerLevels, { users: { "@userId:matrix.org": 0 }, state_default: 50 });
            expect(getSnapshot().canEdit).toBe(false);
        });
    });

    describe("address", () => {
        beforeEach(() => {
            space.currentState.setStateEvents([state(EventType.RoomCanonicalAlias, {})]);
        });

        it("creates an address from the server's name", async () => {
            const model = await create();
            expect(model.getSnapshot().address).toBeUndefined();

            const done = model.createAddress();
            expect(model.getSnapshot().busy).toBe("address");
            await done;

            expect(client.createAlias).toHaveBeenCalledWith("#garden:matrix.org", ROOM_ID);
            expect(client.sendStateEvent).toHaveBeenCalledWith(
                ROOM_ID,
                EventType.RoomCanonicalAlias,
                { alias: "#garden:matrix.org" },
                "",
            );
            expect(model.getSnapshot()).toMatchObject({ address: "#garden:matrix.org", busy: undefined });
            expect(model.getSnapshot().error).toBeUndefined();

            // Other state arriving before the address syncs back does not hide it.
            setState(EventType.RoomAvatar, {});
            expect(model.getSnapshot().address).toBe("#garden:matrix.org");
        });

        it("reports an address that could not be created", async () => {
            vi.mocked(client.createAlias).mockRejectedValue(new MatrixError({ errcode: "M_FORBIDDEN" }, 403));
            const model = await create();
            await model.createAddress();
            expect(model.getSnapshot()).toMatchObject({ address: undefined, error: "address", busy: undefined });
        });
    });

    describe("directory listing", () => {
        it("lists an unlisted server", async () => {
            listedAs(Visibility.Private);
            const model = await create();

            const done = model.setListed(true);
            expect(model.getSnapshot().busy).toBe("listing");
            await done;

            expect(client.setRoomDirectoryVisibility).toHaveBeenCalledWith(ROOM_ID, Visibility.Public);
            expect(model.getSnapshot()).toMatchObject({ listing: "listed", busy: undefined });
        });

        it("says when the homeserver refuses to list it", async () => {
            listedAs(Visibility.Private);
            vi.mocked(client.setRoomDirectoryVisibility).mockRejectedValue(
                new MatrixError({ errcode: "M_FORBIDDEN" }, 403),
            );
            const model = await create();
            await model.setListed(true);
            expect(model.getSnapshot()).toMatchObject({ listing: "refused", busy: undefined });
            expect(model.getSnapshot().error).toBeUndefined();
        });

        it("reports other failures and keeps the last known listing", async () => {
            listedAs(Visibility.Private);
            vi.mocked(client.setRoomDirectoryVisibility).mockRejectedValue(
                new MatrixError({ errcode: "M_UNKNOWN" }, 500),
            );
            const model = await create();
            await model.setListed(true);
            expect(model.getSnapshot()).toMatchObject({ listing: "not_listed", error: "listing", busy: undefined });
        });

        it("unlists a listed server", async () => {
            const model = await create();
            await model.setListed(false);
            expect(client.setRoomDirectoryVisibility).toHaveBeenCalledWith(ROOM_ID, Visibility.Private);
            expect(model.getSnapshot()).toMatchObject({ listing: "not_listed", busy: undefined });
        });

        it("reports a failed unlisting", async () => {
            vi.mocked(client.setRoomDirectoryVisibility).mockRejectedValue(new Error("offline"));
            const model = await create();
            await model.setListed(false);
            expect(model.getSnapshot()).toMatchObject({ listing: "listed", error: "listing", busy: undefined });
        });

        it("makes one change at a time", async () => {
            const { promise, resolve } = Promise.withResolvers<{}>();
            vi.mocked(client.setRoomDirectoryVisibility).mockReturnValue(promise);
            const model = await create();
            const first = model.setListed(false);
            await model.setListed(false);
            await model.createAddress();
            await model.setHiddenFromCrawlers(true);
            resolve({});
            await first;
            expect(client.setRoomTopic).not.toHaveBeenCalled();
            expect(client.setRoomDirectoryVisibility).toHaveBeenCalledTimes(1);
            expect(client.createAlias).not.toHaveBeenCalled();
        });
    });

    describe("crawler opt-out", () => {
        it("adds the tag and keeps the rest of the topic", async () => {
            setState(EventType.RoomTopic, { topic: "Plants **and** more" });
            const model = await create();

            await model.setHiddenFromCrawlers(true);

            expect(client.setRoomTopic).toHaveBeenCalledWith(
                ROOM_ID,
                `Plants **and** more ${NOINDEX}`,
                expect.stringContaining("<strong>and</strong>"),
            );
            expect(model.getSnapshot()).toMatchObject({ hiddenFromCrawlers: true, busy: undefined });
        });

        it("removes the tag and keeps the rest of the topic", async () => {
            setState(EventType.RoomTopic, { topic: `Plants ${NOINDEX} and trees\nWater daily` });
            const model = await create();
            expect(model.getSnapshot()).toMatchObject({ hiddenFromCrawlers: true, hasDescription: true });

            await model.setHiddenFromCrawlers(false);

            expect(client.setRoomTopic).toHaveBeenCalledWith(ROOM_ID, "Plants and trees\nWater daily", undefined);
            expect(model.getSnapshot().hiddenFromCrawlers).toBe(false);
        });

        it("adds the tag to an empty topic", async () => {
            space.currentState.setStateEvents([state(EventType.RoomTopic, {})]);
            const model = await create();
            await model.setHiddenFromCrawlers(true);
            expect(client.setRoomTopic).toHaveBeenCalledWith(ROOM_ID, NOINDEX, undefined);
        });

        it("leaves the topic alone when nothing changes", async () => {
            const model = await create();
            await model.setHiddenFromCrawlers(false);
            expect(client.setRoomTopic).not.toHaveBeenCalled();
            expect(model.getSnapshot().busy).toBeUndefined();
        });

        it("reports a topic that could not be changed", async () => {
            vi.mocked(client.setRoomTopic).mockRejectedValue(new MatrixError({ errcode: "M_FORBIDDEN" }, 403));
            const model = await create();
            await model.setHiddenFromCrawlers(true);
            expect(model.getSnapshot()).toMatchObject({ hiddenFromCrawlers: false, error: "noindex", busy: undefined });
        });
    });

    describe("asking the crawler", () => {
        let fetchSpy: MockInstance<typeof fetch>;

        beforeEach(() => {
            fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
        });

        it("asks the crawler to read the homeserver's directory", async () => {
            const model = await create();

            const done = model.askCrawler();
            expect(model.getSnapshot().crawlRequest).toBe("sending");
            await done;

            expect(fetchSpy).toHaveBeenCalledWith("https://api.matrixrooms.info/discover/matrix.org", {
                method: "POST",
            });
            expect(model.getSnapshot()).toMatchObject({ crawlRequest: "sent", crawlCoolingDown: true });
            expect(Number(localStorage.getItem(CRAWL_KEY))).toBeGreaterThan(0);
        });

        it.each([
            ["a refusal", (): Promise<Response> => Promise.resolve(new Response("", { status: 429 }))],
            ["a network error", (): Promise<Response> => Promise.reject(new TypeError("Failed to fetch"))],
        ])("reports %s and still waits before asking again", async (_, answer) => {
            fetchSpy.mockImplementation(answer);
            const model = await create();
            await model.askCrawler();
            expect(model.getSnapshot()).toMatchObject({ crawlRequest: "failed", crawlCoolingDown: true });
        });

        it("waits an hour before asking again", async () => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            const model = await create();
            await model.askCrawler();
            await model.askCrawler();
            expect(fetchSpy).toHaveBeenCalledTimes(1);

            vi.advanceTimersByTime(CRAWL_COOLDOWN_MS - 1000);
            expect(model.getSnapshot().crawlCoolingDown).toBe(true);
            vi.advanceTimersByTime(1000);
            expect(model.getSnapshot().crawlCoolingDown).toBe(false);

            await model.askCrawler();
            expect(fetchSpy).toHaveBeenCalledTimes(2);
        });

        it("remembers a recent request from an earlier visit", async () => {
            localStorage.setItem(CRAWL_KEY, String(Date.now() - 10 * 60 * 1000));
            const model = await create();
            expect(model.getSnapshot().crawlCoolingDown).toBe(true);
            await model.askCrawler();
            expect(fetchSpy).not.toHaveBeenCalled();
        });

        it("forgets a request older than an hour", async () => {
            localStorage.setItem(CRAWL_KEY, String(Date.now() - CRAWL_COOLDOWN_MS - 1));
            expect((await create()).getSnapshot().crawlCoolingDown).toBe(false);
        });

        it("still works when storage is unavailable", async () => {
            vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
                throw new Error("blocked");
            });
            vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
                throw new Error("blocked");
            });
            const model = await create();
            expect(model.getSnapshot().crawlCoolingDown).toBe(false);
            await model.askCrawler();
            expect(model.getSnapshot()).toMatchObject({ crawlRequest: "sent", crawlCoolingDown: true });
        });

        it("does nothing without a homeserver name", async () => {
            vi.mocked(client.getDomain).mockReturnValue(null);
            const model = await create();
            await model.askCrawler();
            expect(fetchSpy).not.toHaveBeenCalled();
        });
    });

    it("opens the page where the icon and description are edited", async () => {
        const model = await create();
        model.editProfile();
        expect(onEditProfile).toHaveBeenCalled();
    });
});
