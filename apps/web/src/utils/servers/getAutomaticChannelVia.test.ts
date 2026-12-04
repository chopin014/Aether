/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi, beforeEach } from "vitest";
import { EventType, JoinRule, type MatrixClient, RoomType } from "matrix-js-sdk/src/matrix";

import { SPACE_CHILD_JOINABLE_FIELD } from "../../stores/spaces/joinableChild";
import { AUTO_JOIN_SPACE_FIELD, CHANNEL_CREATION_FIELD } from "./channelCreation";
import { getAutomaticChannelVia } from "./getAutomaticChannelVia";

// Captured from a local Synapse when creating a version 12 Space and its public and restricted channels.
const space = "!TLTiggDv1rJ1JAar20PcHZeb6D020ezCyUaSCGCG83c";
const creator = "@creator:channel-validation.local";
const creationContent = { [AUTO_JOIN_SPACE_FIELD]: space, room_version: "12" };
const publicRoom = "!aXhQ6jU5pkr_DxSMdddnSR5DbtzQxQPeAHLN5cdRQqI";
const publicProof = { sender: creator, content: creationContent, origin_server_ts: 1796407801824 };
const restrictedRoom = "!4WU_TS7lsijttHzqTPiEz8pFrqbZW-2kVCxpYPGp-hw";
const restrictedProof = { ...publicProof, origin_server_ts: 1796407801987 };

const legacyRoom = "!old:channel-validation.local";

describe("automatic channel joins", () => {
    const getRoomSummary = vi.fn();
    const getStateEvent = vi.fn();
    const client = { getRoomSummary, getStateEvent } as unknown as MatrixClient;

    beforeEach(() => {
        getRoomSummary.mockReset().mockResolvedValue(undefined);
        getStateEvent.mockReset().mockResolvedValue(undefined);
    });

    it.each([
        [publicRoom, publicProof],
        [restrictedRoom, restrictedProof],
    ])("automatically joins a channel created for its server with a verified route", async (room, proof) => {
        await expect(
            getAutomaticChannelVia(client, space, room, {
                [CHANNEL_CREATION_FIELD]: proof,
            }),
        ).resolves.toEqual(["channel-validation.local"]);
        expect(getRoomSummary).not.toHaveBeenCalled();
    });

    it("requires the channel's create event to match the room and Space", async () => {
        await expect(
            getAutomaticChannelVia(client, "!other:example.org", publicRoom, {
                [CHANNEL_CREATION_FIELD]: publicProof,
            }),
        ).resolves.toBeUndefined();
        await expect(
            getAutomaticChannelVia(client, space, restrictedRoom, {
                [CHANNEL_CREATION_FIELD]: publicProof,
            }),
        ).resolves.toBeUndefined();
        await expect(
            getAutomaticChannelVia(client, space, publicRoom, {
                [CHANNEL_CREATION_FIELD]: { ...publicProof, sender: "@other:example.org" },
            }),
        ).resolves.toBeUndefined();
    });

    it("does not auto-join a channel marked closed even if it was created for the Space", async () => {
        await expect(
            getAutomaticChannelVia(client, space, publicRoom, {
                [CHANNEL_CREATION_FIELD]: publicProof,
                [SPACE_CHILD_JOINABLE_FIELD]: false,
            }),
        ).resolves.toBeUndefined();
        expect(getRoomSummary).not.toHaveBeenCalled();
    });

    it("uses a legacy channel's restricted join rules from the user's homeserver without the Space's route", async () => {
        getRoomSummary.mockResolvedValue({
            room_id: legacyRoom,
            join_rule: JoinRule.Restricted,
            allowed_room_ids: [space],
        });
        await expect(
            getAutomaticChannelVia(client, space, legacyRoom, { via: ["other.example.org"] }),
        ).resolves.toEqual([]);
        expect(getRoomSummary).toHaveBeenCalledExactlyOnceWith(legacyRoom);
    });

    it.each([
        { join_rule: JoinRule.Public, world_readable: false },
        { join_rule: JoinRule.Restricted },
        { join_rule: JoinRule.Restricted, allowed_room_ids: ["!other:example.org"] },
        { join_rule: JoinRule.Restricted, allowed_room_ids: [space], room_type: RoomType.Space },
    ])("does not trust a Space claiming that a legacy room can be joined (%j)", async (summary) => {
        getRoomSummary.mockResolvedValue({ room_id: legacyRoom, ...summary });
        await expect(
            getAutomaticChannelVia(client, space, legacyRoom, {
                [SPACE_CHILD_JOINABLE_FIELD]: true,
            }),
        ).resolves.toBeUndefined();
    });

    it("uses reciprocal state in a legacy public channel whose state can already be read", async () => {
        getRoomSummary.mockResolvedValue({ room_id: legacyRoom, join_rule: JoinRule.Public, world_readable: true });
        getStateEvent.mockResolvedValueOnce({ via: ["channel-validation.local"], canonical: true });
        await expect(getAutomaticChannelVia(client, space, legacyRoom, {})).resolves.toEqual([]);
        expect(getStateEvent).toHaveBeenCalledExactlyOnceWith(legacyRoom, EventType.SpaceParent, space);
    });
});
