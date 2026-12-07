/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    HistoryVisibility,
    JoinRule,
    type MatrixClient,
    MatrixError,
    Preset,
    type Room,
    RoomType,
} from "matrix-js-sdk/src/matrix";

import createRoom, { type IOpts } from "../../../createRoom";
import { createSpace } from "../../../components/views/spaces/SpaceCreateMenu";
import { privateShouldBeEncrypted } from "../../rooms";
import { waitForRoom } from "../../room/waitForRoom";
import { continueDiscordImport, type DiscordImportProgress, startDiscordImport } from "./discordImport";
import { type DiscordImportPlan, type PlannedChannel } from "./discordImportPlan";

vi.mock("../../../createRoom", () => ({ default: vi.fn() }));
vi.mock("../../../components/views/spaces/SpaceCreateMenu", () => ({ createSpace: vi.fn() }));
vi.mock("../../rooms", () => ({ privateShouldBeEncrypted: vi.fn() }));
vi.mock("../../room/waitForRoom", () => ({ waitForRoom: vi.fn() }));

const CATEGORY_ID = /^c_[0-9a-f-]{36}$/;

function channel(key: string, overrides: Partial<PlannedChannel> = {}): PlannedChannel {
    return {
        key,
        name: `channel-${key}`,
        kind: "text",
        source: "text",
        category: "1",
        rank: "V",
        private: false,
        readOnly: false,
        ...overrides,
    };
}

const PLAN: DiscordImportPlan = {
    code: "abc",
    name: "Club",
    description: "A club",
    categories: [
        { key: "1", name: "Text Channels", rank: "V" },
        { key: "5", name: "Voice Channels", rank: "l" },
    ],
    channels: [
        channel("9", { name: "welcome", category: null }),
        channel("2", { name: "general", topic: "Say hi" }),
        channel("3", { name: "news", source: "announcement", readOnly: true, rank: "l" }),
        channel("4", { name: "staff", private: true, rank: "t" }),
        channel("6", { name: "Lounge", kind: "voice", source: "voice", category: "5" }),
    ],
    roles: [{ id: "0", name: "@everyone", permissions: "0", raw: { id: 0, name: "@everyone" } }],
    skipped: { slowMode: 0, ageRestricted: 0, userLimit: 0, bitrate: 0, unsupported: 0 },
};

/** Space state as the homeserver would hold it, updated by the client's sends as if they came back down sync. */
type State = Map<string, Record<string, unknown>>;

function makeSpace(state: State): Room {
    return {
        roomId: "!space:x",
        isSpaceRoom: () => true,
        currentState: {
            getStateEvents: (type: string, stateKey: string) => {
                const content = state.get(`${type}|${stateKey}`);
                return content ? { getContent: () => content } : null;
            },
        },
    } as unknown as Room;
}

function makeChannelRoom(roomId: string, space: string, key: string): Room {
    return {
        roomId,
        currentState: {
            getStateEvents: () => ({ getContent: () => ({ "io.aether.import.discord": { space, channel: key } }) }),
        },
    } as unknown as Room;
}

describe("Discord import", () => {
    let state: State;
    let space: Room;
    let rooms: Room[];
    let client: MatrixClient;
    let sendStateEvent: ReturnType<typeof vi.fn>;
    let progress: DiscordImportProgress[];
    const onProgress = (update: DiscordImportProgress): void => {
        progress.push({ ...update });
    };

    beforeEach(() => {
        state = new Map();
        space = makeSpace(state);
        rooms = [];
        progress = [];
        sendStateEvent = vi.fn(async (_roomId: string, type: string, content: Record<string, unknown>, key: string) => {
            state.set(`${type}|${key}`, content);
            return { event_id: "$e" };
        });
        client = {
            getDomain: () => "x",
            getRooms: () => rooms,
            sendStateEvent,
        } as unknown as MatrixClient;
        vi.mocked(createSpace).mockImplementation(async (_client, _name, _isPublic, _alias, _topic, _avatar, opts) => {
            for (const event of opts!.initial_state!) state.set(`${event.type}|${event.state_key}`, event.content);
            return "!space:x";
        });
        vi.mocked(waitForRoom).mockResolvedValue(space);
        let created = 0;
        vi.mocked(createRoom).mockImplementation(async () => `!room${++created}:x`);
        vi.mocked(privateShouldBeEncrypted).mockReturnValue(true);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.clearAllMocks();
    });

    const createdChannel = (name: string): IOpts =>
        vi.mocked(createRoom).mock.calls.find(([, opts]) => opts.name === name)![1];

    it("creates the server with its categories and record, then every channel in order", async () => {
        const result = await startDiscordImport(client, PLAN, { name: "My club", audience: "friends" }, onProgress);

        expect(result).toEqual({ spaceId: "!space:x", firstTextChannelId: "!room1:x" });
        const [, name, isPublic, , topic, , opts, otherOpts] = vi.mocked(createSpace).mock.calls[0];
        expect([name, isPublic, topic, otherOpts]).toEqual(["My club", false, "A club", { andView: false }]);
        const initial = opts!.initial_state!;
        const categories = initial.filter((event) => event.type === "io.aether.space.category");
        expect(categories.map((event) => event.content)).toEqual([
            { v: 1, name: "Text Channels", order: "V" },
            { v: 1, name: "Voice Channels", order: "l" },
        ]);
        for (const event of categories) expect(event.state_key).toMatch(CATEGORY_ID);
        expect(
            initial.filter((event) => event.type === "io.aether.space.category.deleted").map((e) => e.state_key),
        ).toEqual(["builtin.text", "builtin.voice"]);
        expect(initial).toContainEqual({
            type: "io.aether.import.discord",
            state_key: "roles",
            content: { v: 1, roles: [{ id: 0, name: "@everyone" }] },
        });

        expect(vi.mocked(createRoom).mock.calls.map(([, opts]) => opts.name)).toEqual([
            "welcome",
            "general",
            "news",
            "staff",
            "Lounge",
        ]);
        expect(createdChannel("general")).toMatchObject({
            parentSpace: space,
            linkToParentSpace: false,
            andView: false,
            inlineErrors: true,
            topic: "Say hi",
            joinRule: JoinRule.Restricted,
            encryption: true,
            historyVisibility: HistoryVisibility.Shared,
            createOpts: {
                preset: Preset.PrivateChat,
                creation_content: { "io.aether.import.discord": { space: "!space:x", channel: "2" } },
            },
        });
        expect(createdChannel("general").eventsDefault).toBeUndefined();
        expect(createdChannel("news").eventsDefault).toBe(50);
        expect(createdChannel("staff")).toMatchObject({ joinRule: JoinRule.Invite, suggested: false });
        expect(createdChannel("Lounge").roomType).toBe(RoomType.UnstableCall);

        // Each channel is added to the Space and placed in its category, in the template's order.
        const textCategory = categories[0].state_key;
        expect(state.get("m.space.child|!room1:x")).toEqual({
            "via": ["x"],
            "suggested": true,
            "order": "0000",
            "io.aether.joinable": true,
        });
        expect(state.get("m.space.child|!room4:x")).toMatchObject({ "suggested": false, "io.aether.joinable": false });
        expect(state.get("io.aether.space.channel|!room1:x")).toEqual({ v: 1, category: null, order: "V" });
        expect(state.get("io.aether.space.channel|!room3:x")).toEqual({ v: 1, category: textCategory, order: "l" });
        expect(state.get("io.aether.space.channel|!room5:x")).toEqual({
            v: 1,
            category: categories[1].state_key,
            order: "V",
        });
        expect(state.get("io.aether.import.discord|")).toMatchObject({ status: "done", audience: "friends" });

        expect(progress[0]).toEqual({ creatingServer: true, done: 0, total: 5 });
        expect(progress).toContainEqual({
            creatingServer: false,
            done: 2,
            total: 5,
            channel: "news",
            spaceId: "!space:x",
        });
        expect(progress.at(-1)).toEqual({
            creatingServer: false,
            done: 5,
            total: 5,
            channel: undefined,
            spaceId: "!space:x",
        });
    });

    it("makes a community server's channels public, except the ones Discord hid", async () => {
        await startDiscordImport(client, PLAN, { name: "Club", audience: "community" }, onProgress);
        expect(vi.mocked(createSpace).mock.calls[0][2]).toBe(true);
        expect(createdChannel("general")).toMatchObject({
            joinRule: undefined,
            encryption: false,
            historyVisibility: undefined,
            createOpts: expect.objectContaining({ preset: Preset.PublicChat }),
        });
        expect(createdChannel("staff")).toMatchObject({
            joinRule: JoinRule.Invite,
            encryption: true,
            historyVisibility: HistoryVisibility.Shared,
            createOpts: expect.objectContaining({ preset: Preset.PrivateChat }),
        });
    });

    it("waits out the homeserver's rate limit, showing the wait, and carries on", async () => {
        vi.useFakeTimers();
        vi.mocked(createRoom)
            .mockResolvedValueOnce("!room1:x")
            .mockRejectedValueOnce(new MatrixError({ errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 8000 }, 429))
            .mockResolvedValueOnce("!room2:x")
            .mockResolvedValueOnce("!room3:x")
            .mockResolvedValueOnce("!room4:x")
            .mockResolvedValueOnce("!room5:x");
        sendStateEvent.mockRejectedValueOnce(
            new MatrixError({ errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 3000 }, 429),
        );

        const done = startDiscordImport(client, PLAN, { name: "Club", audience: "friends" }, onProgress);
        await vi.advanceTimersByTimeAsync(0);
        expect(progress.at(-1)).toMatchObject({ waitingUntil: Date.now() + 3000 });
        await vi.advanceTimersByTimeAsync(3000);
        expect(progress.at(-1)).toMatchObject({ channel: "general", waitingUntil: Date.now() + 8000 });
        await vi.advanceTimersByTimeAsync(8000);
        await expect(done).resolves.toMatchObject({ spaceId: "!space:x" });

        expect(createRoom).toHaveBeenCalledTimes(6);
        expect(state.get("m.space.child|!room1:x")).toBeDefined();
        expect(state.get("io.aether.space.channel|!room5:x")).toBeDefined();
        expect(state.get("io.aether.import.discord|")).toMatchObject({ status: "done" });
    });

    it("retries the server's creation when rate limited, without doubling its state", async () => {
        vi.useFakeTimers();
        vi.mocked(createSpace).mockRejectedValueOnce(
            new MatrixError({ errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 500 }, 429),
        );
        const done = startDiscordImport(client, PLAN, { name: "Club", audience: "friends" }, onProgress);
        await vi.advanceTimersByTimeAsync(500);
        await done;
        const [first, second] = vi.mocked(createSpace).mock.calls.map((call) => call[6]!.initial_state!.length);
        expect(second).toBe(first);
    });

    it("stops between channels when aborted, and a continued import finishes without duplicates", async () => {
        const controller = new AbortController();
        vi.mocked(createRoom).mockImplementation(async (_client, opts) => {
            const key = (opts.createOpts!.creation_content as Record<string, { channel: string }>)[
                "io.aether.import.discord"
            ].channel;
            const roomId = `!${key}:x`;
            rooms.push(makeChannelRoom(roomId, "!space:x", key));
            if (key === "2") {
                // The app closes while the request is out: the room exists, but is not added to the Space.
                controller.abort(new Error("closed"));
            }
            return roomId;
        });

        await expect(
            startDiscordImport(client, PLAN, { name: "Club", audience: "friends" }, onProgress, controller.signal),
        ).rejects.toThrow("closed");
        expect(createRoom).toHaveBeenCalledTimes(2);
        expect(state.get("m.space.child|!2:x")).toBeUndefined();
        expect(state.get("io.aether.import.discord|")).toMatchObject({ status: "running" });

        progress = [];
        await expect(continueDiscordImport(client, space, onProgress)).resolves.toEqual({
            spaceId: "!space:x",
            firstTextChannelId: "!9:x",
        });
        // Channels 9 and 2 were found by their mark, not created again.
        expect(createRoom).toHaveBeenCalledTimes(5);
        expect(state.get("m.space.child|!2:x")).toMatchObject({ via: ["x"], order: "0001" });
        expect(state.get("io.aether.space.channel|!2:x")).toBeDefined();
        expect(state.get("io.aether.import.discord|")).toMatchObject({ status: "done" });
        expect(progress[0]).toEqual({
            creatingServer: false,
            done: 0,
            total: 5,
            channel: "welcome",
            spaceId: "!space:x",
        });

        // Continuing a finished import changes nothing.
        sendStateEvent.mockClear();
        await continueDiscordImport(client, space, onProgress);
        expect(createRoom).toHaveBeenCalledTimes(5);
        expect(sendStateEvent).not.toHaveBeenCalled();
    });

    it("keeps fields a newer client added to the record when finishing", async () => {
        await startDiscordImport(client, { ...PLAN, channels: [] }, { name: "Club", audience: "friends" }, onProgress);
        state.set("io.aether.import.discord|", {
            ...state.get("io.aether.import.discord|"),
            status: "running",
            extra: 1,
        });
        await continueDiscordImport(client, space, onProgress);
        expect(state.get("io.aether.import.discord|")).toMatchObject({ status: "done", extra: 1 });
    });

    it("fails clearly", async () => {
        await expect(continueDiscordImport(client, space, onProgress)).rejects.toThrow("no Discord import");

        vi.mocked(createSpace).mockResolvedValueOnce(null);
        await expect(startDiscordImport(client, PLAN, { name: "A", audience: "friends" }, onProgress)).rejects.toThrow(
            "not created",
        );

        vi.mocked(waitForRoom).mockResolvedValueOnce(null);
        await expect(startDiscordImport(client, PLAN, { name: "A", audience: "friends" }, onProgress)).rejects.toThrow(
            "did not arrive",
        );

        vi.mocked(createRoom).mockResolvedValueOnce(null);
        await expect(startDiscordImport(client, PLAN, { name: "A", audience: "friends" }, onProgress)).rejects.toThrow(
            "was not created",
        );

        const refusal = new MatrixError({ errcode: "M_FORBIDDEN" }, 403);
        sendStateEvent.mockRejectedValueOnce(refusal);
        await expect(startDiscordImport(client, PLAN, { name: "A", audience: "friends" }, onProgress)).rejects.toBe(
            refusal,
        );
    });
});
