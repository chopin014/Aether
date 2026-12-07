/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    HistoryVisibility,
    JoinRule,
    KnownMembership,
    type MatrixClient,
    Preset,
    type Room,
    RoomType,
} from "matrix-js-sdk/src/matrix";

import createRoom from "../../createRoom";
import { createSpace } from "../../components/views/spaces/SpaceCreateMenu";
import { privateShouldBeEncrypted } from "../rooms";
import { waitForRoom } from "../room/waitForRoom";
import { createServer } from "./createServer";
import { giveServerAddress, publishServer } from "./listServer";

vi.mock("../../createRoom", () => ({ default: vi.fn() }));
vi.mock("../../components/views/spaces/SpaceCreateMenu", () => ({ createSpace: vi.fn() }));
vi.mock("../rooms", () => ({ privateShouldBeEncrypted: vi.fn() }));
vi.mock("../room/waitForRoom", () => ({ waitForRoom: vi.fn() }));
vi.mock("./listServer", () => ({ giveServerAddress: vi.fn(), publishServer: vi.fn() }));

describe("createServer", () => {
    const client = {} as MatrixClient;
    const space = { roomId: "!space:x", isSpaceRoom: () => true } as unknown as Room;
    const avatar = new File(["icon"], "icon.png");

    beforeEach(() => {
        vi.mocked(createSpace).mockResolvedValue("!space:x");
        vi.mocked(createRoom).mockImplementation(async (_client, opts) =>
            opts.roomType === RoomType.UnstableCall ? "!voice:x" : "!text:x",
        );
        vi.mocked(waitForRoom).mockImplementation(async (_client, roomId) => (roomId === "!space:x" ? space : null));
        vi.mocked(privateShouldBeEncrypted).mockReturnValue(true);
        vi.mocked(giveServerAddress).mockReset().mockResolvedValue("#club:x");
        vi.mocked(publishServer).mockReset().mockResolvedValue("listed");
    });

    it("creates a private friends server with a general text and a General voice channel", async () => {
        const onStep = vi.fn();
        await expect(
            createServer(client, { name: "Alice's server", audience: "friends", avatar }, onStep),
        ).resolves.toEqual({ spaceId: "!space:x", textChannelId: "!text:x", voiceChannelId: "!voice:x" });

        expect(createSpace).toHaveBeenCalledWith(
            client,
            "Alice's server",
            false,
            undefined,
            undefined,
            avatar,
            {},
            {
                andView: false,
            },
        );
        expect(onStep.mock.calls).toEqual([["server"], ["channels"]]);
        const shared = {
            parentSpace: space,
            suggested: true,
            andView: false,
            joinRule: JoinRule.Restricted,
            encryption: true,
            historyVisibility: HistoryVisibility.Shared,
            createOpts: { preset: Preset.PrivateChat },
        };
        expect(createRoom).toHaveBeenCalledWith(client, expect.objectContaining({ ...shared, name: "general" }));
        expect(createRoom).toHaveBeenCalledWith(
            client,
            expect.objectContaining({ ...shared, name: "General", roomType: RoomType.UnstableCall }),
        );
        // The text channel is opened afterwards, so creation waits until it is joined.
        const joined = vi.mocked(waitForRoom).mock.calls.find(([, roomId]) => roomId === "!text:x")![2];
        expect(joined({ getMyMembership: () => KnownMembership.Join } as Room)).toBe(true);
        // A friends server is never given a public address or listed.
        expect(giveServerAddress).not.toHaveBeenCalled();
        expect(publishServer).not.toHaveBeenCalled();
    });

    it("keeps the text channel a text room when createRoom writes into its options", async () => {
        // Like the real createRoom: set the room type and name on createOpts, wait for the homeserver, then create.
        const created: Array<{ name?: string; type?: unknown }> = [];
        vi.mocked(createRoom).mockImplementation(async (_client, opts) => {
            const createOpts = opts.createOpts! as { creation_content?: Record<string, unknown>; name?: string };
            if (opts.roomType) createOpts.creation_content = { type: opts.roomType };
            await Promise.resolve();
            createOpts.name = opts.name;
            await Promise.resolve();
            created.push({ name: createOpts.name, type: createOpts.creation_content?.type });
            return createOpts.creation_content?.type === RoomType.UnstableCall ? "!voice:x" : "!text:x";
        });

        await expect(createServer(client, { name: "A", audience: "friends" })).resolves.toMatchObject({
            textChannelId: "!text:x",
            voiceChannelId: "!voice:x",
        });
        expect(created).toEqual(
            expect.arrayContaining([
                { name: "general", type: undefined },
                { name: "General", type: RoomType.UnstableCall },
            ]),
        );
    });

    it("makes a community server and its channels public", async () => {
        await expect(createServer(client, { name: "Club", audience: "community" })).resolves.toMatchObject({
            listing: "listed",
        });
        expect(createSpace).toHaveBeenCalledWith(
            client,
            "Club",
            true,
            undefined,
            undefined,
            undefined,
            {},
            {
                andView: false,
            },
        );
        expect(createRoom).toHaveBeenCalledWith(
            client,
            expect.objectContaining({
                joinRule: undefined,
                encryption: false,
                createOpts: { preset: Preset.PublicChat },
            }),
        );
        // Public channels already show their history to anyone through their preset.
        for (const [, opts] of vi.mocked(createRoom).mock.calls) expect(opts.historyVisibility).toBeUndefined();
        // Crawlers only index rooms with an address, and the directory entry is checked rather than assumed.
        expect(giveServerAddress).toHaveBeenCalledWith(client, "!space:x", "Club");
        expect(publishServer).toHaveBeenCalledWith(client, "!space:x");
    });

    it("reports a community server its homeserver refused to list", async () => {
        vi.mocked(publishServer).mockResolvedValue("refused");
        vi.mocked(giveServerAddress).mockResolvedValue(undefined);
        await expect(createServer(client, { name: "Club", audience: "community" })).resolves.toMatchObject({
            spaceId: "!space:x",
            listing: "refused",
        });
    });

    it("fails when the server never arrives or a channel is not created", async () => {
        vi.mocked(waitForRoom).mockResolvedValue(null);
        await expect(createServer(client, { name: "A", audience: "friends" })).rejects.toThrow();

        vi.mocked(waitForRoom).mockResolvedValue(space);
        vi.mocked(createRoom).mockResolvedValue(null);
        await expect(createServer(client, { name: "A", audience: "friends" })).rejects.toThrow();

        vi.mocked(createSpace).mockResolvedValue(null);
        await expect(createServer(client, { name: "A", audience: "friends" })).rejects.toThrow();
    });
});
