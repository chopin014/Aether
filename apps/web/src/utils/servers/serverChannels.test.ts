// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import { KnownMembership, type MatrixClient, MatrixError, type Room, RoomType } from "matrix-js-sdk/src/matrix";

import {
    joinChannels,
    type JoinChannelsOptions,
    type JoinChannelsResult,
    joinChannelsUntilHeldBack,
    RateLimitHold,
    listJoinableChannels,
    listServerChildren,
    type ServerChannel,
} from "./serverChannels";
import { joinRoomOnce } from "../room/joinRoomOnce";

const SPACE = "!space:x";

const child = (roomId: string, order?: string, suggested = false, ts = 1) => ({
    type: "m.space.child",
    state_key: roomId,
    sender: "@admin:x",
    origin_server_ts: ts,
    content: { via: ["x"], order, suggested },
});

const entry = (roomId: string, extra: Record<string, unknown> = {}) => ({
    room_id: roomId,
    name: roomId.slice(1, roomId.indexOf(":")),
    num_joined_members: 3,
    world_readable: false,
    guest_can_join: false,
    children_state: [],
    ...extra,
});

function makeClient(pages: { rooms: unknown[]; next_batch?: string }[], joined: string[] = []): MatrixClient {
    const getRoomHierarchy = vi.fn();
    for (const page of pages) getRoomHierarchy.mockResolvedValueOnce(page);
    return {
        getRoomHierarchy,
        getRoom: (roomId: string) =>
            joined.includes(roomId) ? ({ getMyMembership: () => KnownMembership.Join } as Room) : null,
        joinRoom: vi.fn(),
    } as unknown as MatrixClient;
}

describe("listJoinableChannels", () => {
    it("lists joinable channels in the server's order, across pages", async () => {
        const client = makeClient(
            [
                {
                    rooms: [
                        entry(SPACE, {
                            room_type: RoomType.Space,
                            children_state: [
                                child("!voice:x", "b"),
                                child("!general:x", "a", true),
                                child("!sub:x", "c"),
                                child("!secret:x", "d"),
                                child("!members:x", "e"),
                                child("!others:x", "f"),
                                child("!joined:x", "g"),
                                child("!late:x", "h"),
                                child("!missing:x", "i"),
                            ],
                        }),
                        entry("!voice:x", { room_type: RoomType.UnstableCall, join_rule: "restricted" }),
                        entry("!general:x", { join_rule: "public", topic: "Say hi", avatar_url: "mxc://x/icon" }),
                        entry("!sub:x", { room_type: RoomType.Space }),
                        entry("!secret:x", { join_rule: "invite" }),
                        entry("!members:x", { join_rule: "restricted", allowed_room_ids: [SPACE] }),
                        entry("!others:x", { join_rule: "restricted", allowed_room_ids: ["!elsewhere:x"] }),
                        entry("!joined:x"),
                    ],
                    next_batch: "next",
                },
                { rooms: [entry("!late:x", { room_type: RoomType.ElementVideo })] },
            ],
            ["!joined:x"],
        );

        const channels = await listJoinableChannels(client, SPACE);

        expect(client.getRoomHierarchy).toHaveBeenNthCalledWith(2, SPACE, 50, 1, false, "next");
        expect(channels.map((channel) => [channel.roomId, channel.kind])).toEqual([
            ["!general:x", "text"],
            ["!voice:x", "voice"],
            ["!members:x", "text"],
            ["!late:x", "voice"],
        ]);
        expect(channels[0]).toEqual({
            roomId: "!general:x",
            name: "general",
            kind: "text",
            topic: "Say hi",
            memberCount: 3,
            suggested: true,
            via: ["x"],
            avatarUrl: "mxc://x/icon",
            roomType: undefined,
            addedAt: 1,
        });
        expect(channels[1].roomType).toBe(RoomType.UnstableCall);
    });

    it("lists the servers nested in a server apart from its channels, leaving out joined and closed ones", async () => {
        const client = makeClient(
            [
                {
                    rooms: [
                        entry(SPACE, {
                            room_type: RoomType.Space,
                            children_state: [
                                child("!general:x", "a"),
                                child("!sub:x", "b"),
                                child("!joinedsub:x", "c"),
                                child("!closedsub:x", "d"),
                            ],
                        }),
                        entry("!general:x"),
                        entry("!sub:x", { room_type: RoomType.Space, avatar_url: "mxc://x/sub" }),
                        entry("!joinedsub:x", { room_type: RoomType.Space }),
                        entry("!closedsub:x", { room_type: RoomType.Space, join_rule: "invite" }),
                    ],
                },
            ],
            ["!joinedsub:x"],
        );

        const { channels, subservers } = await listServerChildren(client, SPACE);

        expect(channels.map((channel) => channel.roomId)).toEqual(["!general:x"]);
        expect(subservers).toEqual([
            expect.objectContaining({
                roomId: "!sub:x",
                name: "sub",
                roomType: RoomType.Space,
                avatarUrl: "mxc://x/sub",
            }),
        ]);
    });

    it("returns nothing when the hierarchy leaves out the server", async () => {
        const client = makeClient([{ rooms: [] }]);
        await expect(listJoinableChannels(client, SPACE)).resolves.toEqual([]);
        await expect(listServerChildren(makeClient([{ rooms: [] }]), SPACE)).resolves.not.toHaveProperty("isServer");
    });

    it("counts the rooms the server lists that the homeserver left out", async () => {
        const client = makeClient([
            {
                rooms: [
                    entry(SPACE, {
                        room_type: RoomType.Space,
                        children_state: [child("!general:x", "a"), child("!members-only:x", "b")],
                    }),
                    entry("!general:x"),
                ],
            },
        ]);
        await expect(listServerChildren(client, SPACE)).resolves.toMatchObject({ unlisted: 1 });
        const complete = makeClient([
            {
                rooms: [
                    entry(SPACE, { room_type: RoomType.Space, children_state: [child("!general:x", "a")] }),
                    entry("!general:x"),
                ],
            },
        ]);
        await expect(listServerChildren(complete, SPACE)).resolves.not.toHaveProperty("unlisted");
    });

    it("says whether the room looked up is a server", async () => {
        const server = makeClient([{ rooms: [entry(SPACE, { room_type: RoomType.Space })] }]);
        await expect(listServerChildren(server, SPACE)).resolves.toMatchObject({ isServer: true });
        const plainRoom = makeClient([{ rooms: [entry(SPACE)] }]);
        await expect(listServerChildren(plainRoom, SPACE)).resolves.toMatchObject({ isServer: false });
    });
});

describe("joinChannels", () => {
    const channel = (roomId: string): ServerChannel => ({
        roomId,
        name: roomId,
        kind: "text",
        memberCount: 1,
        suggested: false,
        via: ["x"],
    });

    it("joins every channel, keeps the server's order and reports failures", async () => {
        const client = makeClient([]);
        vi.mocked(client.joinRoom).mockImplementation(async (roomId) => {
            if (roomId === "!b") throw new Error("forbidden");
            if (roomId === "!a") await new Promise((resolve) => setTimeout(resolve, 5));
            return {} as Room;
        });
        const channels = ["!a", "!b", "!c", "!d", "!e"].map(channel);

        const result = await joinChannels(client, channels, { concurrency: 2 });

        expect(result.joined).toEqual(["!a", "!c", "!d", "!e"]);
        expect(result.failed).toEqual([channels[1]]);
        expect(client.joinRoom).toHaveBeenCalledWith("!a", { viaServers: ["x"] });
    });

    it("waits as long as the homeserver asks when it holds joins back, then joins the rest in order", async () => {
        const client = makeClient([]);
        let refusals = 1;
        const calls: string[] = [];
        vi.mocked(client.joinRoom).mockImplementation(async (roomId) => {
            calls.push(roomId);
            if (roomId === "!b" && refusals-- > 0) {
                throw new MatrixError({ errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 30 }, 429);
            }
            return {} as Room;
        });
        const onRateLimited = vi.fn();
        const started = Date.now();

        const result = await joinChannels(client, ["!a", "!b", "!c"].map(channel), { concurrency: 1, onRateLimited });

        expect(result).toEqual({ joined: ["!a", "!b", "!c"], failed: [] });
        expect(calls).toEqual(["!a", "!b", "!b", "!c"]);
        expect(onRateLimited).toHaveBeenCalledTimes(1);
        expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    });

    it("reports each channel as it is joined, before the rest are", async () => {
        const client = makeClient([]);
        const { promise: lastJoin, resolve: finishLastJoin } = Promise.withResolvers<Room>();
        vi.mocked(client.joinRoom).mockImplementation((roomId) =>
            roomId === "!b" ? lastJoin : Promise.resolve({} as Room),
        );
        const onJoined = vi.fn();

        const joining = joinChannels(client, ["!a", "!b"].map(channel), { concurrency: 2, onJoined });
        await vi.waitFor(() => expect(onJoined).toHaveBeenCalledWith("!a"));
        expect(onJoined).not.toHaveBeenCalledWith("!b");
        finishLastJoin({} as Room);
        await joining;
        expect(onJoined).toHaveBeenCalledWith("!b");
    });

    it("shares a join of the same channel that is already under way", async () => {
        const client = makeClient([]);
        const { promise: join, resolve: finishJoin } = Promise.withResolvers<Room>();
        vi.mocked(client.joinRoom).mockReturnValue(join);

        const fromChannelList = joinRoomOnce(client, "!a", { viaServers: ["x"] });
        const joining = joinChannels(client, [channel("!a")]);
        finishJoin({} as Room);

        await expect(joining).resolves.toEqual({ joined: ["!a"], failed: [] });
        await fromChannelList;
        expect(client.joinRoom).toHaveBeenCalledTimes(1);
    });

    it("does nothing for no channels", async () => {
        const client = makeClient([]);
        await expect(joinChannels(client, [])).resolves.toEqual({ joined: [], failed: [] });
    });
});

describe("RateLimitHold", () => {
    it("holds back only for a rate limit, using the homeserver's wait or a default", () => {
        const limit = new RateLimitHold();
        expect(limit.hold(new Error("offline"))).toBe(false);
        expect(limit.hold(new MatrixError({ errcode: "M_FORBIDDEN" }, 403))).toBe(false);
        expect(limit.hold(new MatrixError({ errcode: "M_LIMIT_EXCEEDED" }, 429))).toBe(true);
    });

    it("waits until the latest time the homeserver asked for", async () => {
        const limit = new RateLimitHold();
        expect(limit.holding).toBe(false);
        limit.hold(new MatrixError({ errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 20 }, 429));
        limit.hold(new MatrixError({ errcode: "M_LIMIT_EXCEEDED", retry_after_ms: 5 }, 429));
        const started = Date.now();
        expect(limit.holding).toBe(true);
        await limit.wait();
        expect(Date.now() - started).toBeGreaterThanOrEqual(15);
        expect(limit.holding).toBe(false);
    });
});

describe("joinChannelsUntilHeldBack", () => {
    const channels: ServerChannel[] = [
        { roomId: "!a", name: "a", kind: "text", memberCount: 1, suggested: false, via: [] },
    ];

    it("reports how joining went when nothing held it back", async () => {
        const join = vi.fn().mockResolvedValue({ joined: ["!a"], failed: [] });
        await expect(joinChannelsUntilHeldBack(makeClient([]), channels, join)).resolves.toEqual({
            joined: ["!a"],
            failed: [],
        });
    });

    it("passes on who wants to know of each join", async () => {
        const join = vi.fn().mockResolvedValue({ joined: ["!a"], failed: [] });
        const onJoined = vi.fn();
        await joinChannelsUntilHeldBack(makeClient([]), channels, join, { onJoined });
        expect(join).toHaveBeenCalledWith(expect.anything(), channels, expect.objectContaining({ onJoined }));
    });

    it("reports nothing once the homeserver holds the joins back", async () => {
        const join = vi.fn((_client, _channels, options?: JoinChannelsOptions) => {
            options?.onRateLimited?.();
            return new Promise<JoinChannelsResult>(() => {});
        });
        await expect(joinChannelsUntilHeldBack(makeClient([]), channels, join)).resolves.toBeUndefined();
    });
});
