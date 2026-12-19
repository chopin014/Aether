// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KnownMembership, type MatrixClient, type Room, RoomType } from "matrix-js-sdk/src/matrix";

import {
    defaultChannelSelection,
    JOIN_ALL_LIMIT,
    lookUpWhileJoining,
    onServerJoined,
    onServerJoinFailed,
    openFirstChannel,
} from "./joinServer";
import { joinChannels, joinChannelsUntilHeldBack, listServerChildren, type ServerChannel } from "./serverChannels";
import { UnjoinedChannelsStore } from "../../stores/spaces/UnjoinedChannelsStore";
import { PendingServersStore } from "../../stores/spaces/PendingServersStore";
import { waitForRoom } from "../room/waitForRoom";
import Modal from "../../Modal";
import SettingsStore from "../../settings/SettingsStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { ChooseServerChannelsDialog } from "../../components/views/dialogs/ChooseServerChannelsDialog";

vi.mock("./serverChannels", () => ({
    listServerChildren: vi.fn(),
    joinChannels: vi.fn(),
    joinChannelsUntilHeldBack: vi.fn(),
}));
vi.mock("../room/waitForRoom", () => ({ waitForRoom: vi.fn() }));
vi.mock("../../Modal", () => ({ default: { createDialog: vi.fn() } }));
vi.mock("../../components/views/dialogs/ChooseServerChannelsDialog", () => ({ ChooseServerChannelsDialog: vi.fn() }));

const SPACE = "!space:x";
const client = { getRoom: () => null, getRooms: () => [] } as unknown as MatrixClient;

const channel = (roomId: string, kind: "text" | "voice" = "text", suggested = false): ServerChannel => ({
    roomId,
    name: roomId,
    kind,
    memberCount: 1,
    suggested,
    via: [],
});
const many = (count: number): ServerChannel[] =>
    Array.from({ length: count }, (_, index) => channel(`!c${index}`, index % 2 ? "voice" : "text"));

describe("defaultChannelSelection", () => {
    it("ticks every channel of a small server", () => {
        expect(defaultChannelSelection(many(JOIN_ALL_LIMIT)).size).toBe(JOIN_ALL_LIMIT);
    });

    it("ticks a large server's suggested channels", () => {
        const channels = [...many(11), channel("!pick", "text", true)];
        expect([...defaultChannelSelection(channels)]).toEqual(["!pick"]);
    });

    it("falls back to the first text and voice channel", () => {
        expect([...defaultChannelSelection(many(11))]).toEqual(["!c0", "!c1"]);
        expect([...defaultChannelSelection(Array.from({ length: 11 }, (_, i) => channel(`!t${i}`)))]).toEqual(["!t0"]);
    });
});

describe("server joining", () => {
    const space = {
        roomId: SPACE,
        isSpaceRoom: () => true,
        getMyMembership: () => KnownMembership.Join,
        currentState: { getStateEvents: () => ({}) },
    } as unknown as Room;
    let viewing: string | null;
    const server = (channels: ServerChannel[]) => ({ channels, subservers: [], isServer: true });

    beforeEach(() => {
        viewing = SPACE;
        vi.spyOn(SDKContextClass.instance.roomViewStore, "getRoomId").mockImplementation(() => viewing);
        vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
        vi.spyOn(UnjoinedChannelsStore.instance, "remember").mockImplementation(() => {});
        vi.mocked(waitForRoom).mockImplementation(async (_client, roomId, ready) =>
            roomId === SPACE && ready(space) ? space : ({ roomId } as Room),
        );
        vi.mocked(joinChannels).mockImplementation(async (_client, channels, options) => {
            for (const c of channels) options?.onJoined?.(c.roomId);
            return { joined: channels.map((c) => c.roomId), failed: [] };
        });
        vi.mocked(joinChannelsUntilHeldBack).mockImplementation(async (client, channels, join, options) =>
            (join ?? joinChannels)(client, channels, { onJoined: options?.onJoined }),
        );
        vi.spyOn(SettingsStore, "getValue").mockReturnValue(true);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.mocked(listServerChildren).mockReset();
        vi.mocked(waitForRoom).mockReset();
        for (const { roomId } of PendingServersStore.instance.servers) PendingServersStore.instance.remove(roomId);
    });

    const pendingIds = (): string[] => PendingServersStore.instance.servers.map((s) => s.roomId);

    it("shows a server found where it says it is one in the rail as soon as its join starts", () => {
        vi.mocked(listServerChildren).mockReturnValue(new Promise(() => {}));
        lookUpWhileJoining(client, SPACE, { name: "Garden", avatarUrl: "mxc://x/a", roomType: RoomType.Space });
        expect(PendingServersStore.instance.servers).toEqual([
            { roomId: SPACE, name: "Garden", avatarUrl: "mxc://x/a" },
        ]);
    });

    it("shows a server in the rail once the lookup made alongside its join says it is one", async () => {
        vi.mocked(listServerChildren).mockResolvedValueOnce({ ...server([]), name: "Garden" });
        lookUpWhileJoining(client, SPACE);
        await vi.waitFor(() =>
            expect(PendingServersStore.instance.servers).toEqual([{ roomId: SPACE, name: "Garden" }]),
        );

        vi.mocked(listServerChildren).mockResolvedValueOnce({ channels: [], subservers: [], isServer: false });
        lookUpWhileJoining(client, "!plain:x");
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(pendingIds()).toEqual([SPACE]);
    });

    it("shows a server the client has but the user left, or is invited to, in the rail while it is joined", async () => {
        for (const membership of [KnownMembership.Leave, KnownMembership.Invite]) {
            const cached = {
                roomId: SPACE,
                name: "Garden",
                isSpaceRoom: () => true,
                getMyMembership: () => membership,
                getMxcAvatarUrl: () => "mxc://x/a",
            };
            const rejoining = { ...client, getRoom: () => cached } as unknown as MatrixClient;
            const lookUp = Promise.withResolvers<ReturnType<typeof server>>();
            vi.mocked(listServerChildren).mockReturnValueOnce(lookUp.promise);
            lookUpWhileJoining(rejoining, SPACE);
            expect(PendingServersStore.instance.servers).toEqual([
                { roomId: SPACE, name: "Garden", avatarUrl: "mxc://x/a" },
            ]);
            expect(listServerChildren).toHaveBeenLastCalledWith(rejoining, SPACE);

            // The lookup's answer still finds the user outside the server, so it stays shown.
            lookUp.resolve(server([]));
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(pendingIds()).toEqual([SPACE]);
            onServerJoinFailed(SPACE);
        }
    });

    it("leaves the rail alone when the join is over before the lookup answers", async () => {
        const lookUp = Promise.withResolvers<ReturnType<typeof server>>();
        vi.mocked(listServerChildren).mockReturnValueOnce(lookUp.promise);
        lookUpWhileJoining(client, SPACE);
        onServerJoinFailed(SPACE);
        lookUp.resolve(server([]));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(pendingIds()).toEqual([]);
    });

    it("takes a server out of the rail again when its join fails", () => {
        vi.mocked(listServerChildren).mockReturnValue(new Promise(() => {}));
        lookUpWhileJoining(client, SPACE, { name: "Garden", roomType: RoomType.Space });
        onServerJoinFailed(SPACE);
        expect(pendingIds()).toEqual([]);
    });

    it("keeps a joined server in the rail as being joined until it arrives", async () => {
        const arrived = Promise.withResolvers<Room | null>();
        vi.mocked(waitForRoom).mockReturnValueOnce(arrived.promise);
        vi.mocked(listServerChildren).mockResolvedValue(server([channel("!general")]));
        PendingServersStore.instance.add({ roomId: SPACE, name: "Garden" });
        await onServerJoined(client, SPACE);
        expect(pendingIds()).toEqual([SPACE]);
        arrived.resolve(space);
        await vi.waitFor(() => expect(pendingIds()).toEqual([]));
    });

    it("takes a joined room out of the rail when it turns out not to be a server", async () => {
        vi.mocked(waitForRoom).mockReturnValueOnce(new Promise(() => {}));
        vi.mocked(listServerChildren).mockResolvedValue({ channels: [], subservers: [], isServer: false });
        PendingServersStore.instance.add({ roomId: SPACE, name: "Garden" });
        await onServerJoined(client, SPACE);
        expect(pendingIds()).toEqual([]);
    });

    it("joins every channel of a small server and opens the first text channel, without waiting for sync", async () => {
        const channels = [channel("!voice", "voice"), channel("!general")];
        vi.mocked(listServerChildren).mockResolvedValue(server(channels));

        await onServerJoined(client, SPACE);

        expect(joinChannelsUntilHeldBack).toHaveBeenCalledWith(
            client,
            channels,
            expect.any(Function),
            expect.anything(),
        );
        expect(waitForRoom).not.toHaveBeenCalled();
        expect(Modal.createDialog).not.toHaveBeenCalled();
        expect(UnjoinedChannelsStore.instance.remember).toHaveBeenCalledWith(client, SPACE, server(channels));
        expect(defaultDispatcher.dispatch).toHaveBeenCalledTimes(1);
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, room_id: "!general", joining: true }),
        );
    });

    it("opens the first text channel as soon as it is joined, even when the homeserver holds the rest back", async () => {
        const channels = [channel("!voice", "voice"), channel("!general"), channel("!memes")];
        vi.mocked(listServerChildren).mockResolvedValue(server(channels));
        vi.mocked(joinChannelsUntilHeldBack).mockImplementation(async (_client, _channels, _join, options) => {
            options?.onJoined?.("!voice");
            options?.onJoined?.("!general");
            return undefined;
        });

        await onServerJoined(client, SPACE);

        expect(defaultDispatcher.dispatch).toHaveBeenCalledTimes(1);
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, room_id: "!general" }),
        );
    });

    it("opens the first text channel that was joined when the first one could not be", async () => {
        const channels = [channel("!voice", "voice"), channel("!banned"), channel("!general")];
        vi.mocked(listServerChildren).mockResolvedValue(server(channels));
        vi.mocked(joinChannels).mockImplementation(async (_client, _channels, options) => {
            options?.onJoined?.("!voice");
            options?.onJoined?.("!general");
            return { joined: ["!voice", "!general"], failed: [channels[1]] };
        });

        await onServerJoined(client, SPACE);
        await Promise.resolve();

        expect(defaultDispatcher.dispatch).toHaveBeenCalledTimes(1);
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, room_id: "!general", joining: true }),
        );
    });

    it("falls back once the joins held back by the homeserver are done, unless the user went elsewhere", async () => {
        const channels = [channel("!banned"), channel("!general")];
        vi.mocked(listServerChildren).mockResolvedValue(server(channels));
        for (const goneElsewhere of [false, true]) {
            vi.mocked(defaultDispatcher.dispatch).mockClear();
            viewing = SPACE;
            const { promise: joinsDone, resolve: finishJoins } = Promise.withResolvers<void>();
            vi.mocked(joinChannels).mockImplementation(async () => {
                await joinsDone;
                return { joined: ["!general"], failed: [channels[0]] };
            });
            vi.mocked(joinChannelsUntilHeldBack).mockImplementation(async (client, channels, join, options) => {
                void (join ?? joinChannels)(client, channels, { onJoined: options?.onJoined });
                return undefined;
            });

            await onServerJoined(client, SPACE);
            expect(defaultDispatcher.dispatch).not.toHaveBeenCalled();

            if (goneElsewhere) viewing = "!elsewhere:x";
            finishJoins();
            await new Promise((resolve) => setTimeout(resolve, 0));

            if (goneElsewhere) expect(defaultDispatcher.dispatch).not.toHaveBeenCalled();
            else
                expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
                    expect.objectContaining({ action: Action.ViewRoom, room_id: "!general" }),
                );
        }
    });

    it("does not pull the user away from somewhere they went while the channels were joined", async () => {
        vi.mocked(listServerChildren).mockResolvedValue(server([channel("!general")]));
        viewing = "!elsewhere:x";
        await onServerJoined(client, SPACE);
        expect(defaultDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it("uses the lookup started alongside the join", async () => {
        vi.mocked(listServerChildren).mockResolvedValue(server([channel("!general")]));
        lookUpWhileJoining(client, SPACE);
        await onServerJoined(client, SPACE);
        expect(listServerChildren).toHaveBeenCalledTimes(1);
        expect(joinChannelsUntilHeldBack).toHaveBeenCalled();
    });

    it("looks the server up again when it could not be seen from outside", async () => {
        vi.mocked(listServerChildren)
            .mockRejectedValueOnce(new Error("forbidden"))
            .mockResolvedValueOnce(server([channel("!general")]));
        lookUpWhileJoining(client, SPACE);
        await onServerJoined(client, SPACE);
        expect(listServerChildren).toHaveBeenCalledTimes(2);
        expect(joinChannelsUntilHeldBack).toHaveBeenCalled();

        vi.mocked(listServerChildren)
            .mockResolvedValueOnce({ channels: [], subservers: [] })
            .mockResolvedValueOnce(server([channel("!general")]));
        lookUpWhileJoining(client, SPACE);
        await onServerJoined(client, SPACE);
        expect(listServerChildren).toHaveBeenCalledTimes(4);
    });

    it("looks the server up again when it kept some channels from someone outside it", async () => {
        vi.mocked(listServerChildren)
            .mockResolvedValueOnce({ ...server([channel("!general")]), unlisted: 1 })
            .mockResolvedValueOnce(server([channel("!general"), channel("!members-only")]));
        lookUpWhileJoining(client, SPACE);
        await onServerJoined(client, SPACE);
        expect(listServerChildren).toHaveBeenCalledTimes(2);
        expect(vi.mocked(joinChannelsUntilHeldBack).mock.calls[0][1].map((c) => c.roomId)).toEqual([
            "!general",
            "!members-only",
        ]);
    });

    it("looks nothing up while joining a room the user is in or a channel of a joined server", () => {
        const known = {
            ...client,
            getRoom: () => ({ getMyMembership: () => KnownMembership.Join }),
        } as unknown as MatrixClient;
        lookUpWhileJoining(known, SPACE);
        const parent = {
            isSpaceRoom: () => true,
            getMyMembership: () => KnownMembership.Join,
            currentState: { getStateEvents: (_type: string, key: string) => (key === "!channel:x" ? {} : null) },
        };
        const member = { ...client, getRooms: () => [parent] } as unknown as MatrixClient;
        lookUpWhileJoining(member, "!channel:x");
        lookUpWhileJoining(client, "#alias:x");
        expect(listServerChildren).not.toHaveBeenCalled();
    });

    it("joins nine channels at most, which with the server fits the homeserver's default allowance", () => {
        expect(JOIN_ALL_LIMIT).toBe(9);
    });

    it("asks which channels to join in a large server, once the server has arrived", async () => {
        const channels = many(JOIN_ALL_LIMIT + 1);
        vi.mocked(listServerChildren).mockResolvedValue(server(channels));
        await onServerJoined(client, SPACE);
        expect(joinChannelsUntilHeldBack).not.toHaveBeenCalled();
        expect(waitForRoom).toHaveBeenCalled();
        expect(Modal.createDialog).toHaveBeenCalledWith(ChooseServerChannelsDialog, { client, space, channels });
    });

    it("asks for a small server too when joining every channel is turned off", async () => {
        vi.mocked(SettingsStore.getValue).mockReturnValue(false);
        vi.mocked(listServerChildren).mockResolvedValue(server(many(2)));
        await onServerJoined(client, SPACE);
        expect(joinChannelsUntilHeldBack).not.toHaveBeenCalled();
        expect(Modal.createDialog).toHaveBeenCalled();
    });

    it("does nothing for a room that is not a server, a server without new channels, or a failed listing", async () => {
        vi.mocked(listServerChildren).mockResolvedValueOnce({ channels: [], subservers: [], isServer: false });
        await onServerJoined(client, SPACE);
        expect(UnjoinedChannelsStore.instance.remember).not.toHaveBeenCalled();

        vi.mocked(listServerChildren).mockResolvedValueOnce(server([]));
        await onServerJoined(client, SPACE);
        vi.mocked(listServerChildren).mockRejectedValueOnce(new Error("offline"));
        await onServerJoined(client, SPACE);
        expect(joinChannelsUntilHeldBack).not.toHaveBeenCalled();
        expect(Modal.createDialog).not.toHaveBeenCalled();
    });

    it("opens the first chosen channel only while the user is still on the server", async () => {
        viewing = "!elsewhere:x";
        await openFirstChannel(client, SPACE, [channel("!general")], ["!general"]);
        expect(defaultDispatcher.dispatch).not.toHaveBeenCalled();
    });

    it("opens nothing when no text channel was chosen or it never arrives", async () => {
        await openFirstChannel(client, SPACE, [channel("!voice", "voice")], ["!voice"]);
        vi.mocked(waitForRoom).mockResolvedValueOnce(null);
        await openFirstChannel(client, SPACE, [channel("!general")], ["!general"]);
        expect(defaultDispatcher.dispatch).not.toHaveBeenCalled();
    });
});
