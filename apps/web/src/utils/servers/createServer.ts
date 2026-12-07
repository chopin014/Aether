/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    HistoryVisibility,
    JoinRule,
    KnownMembership,
    type MatrixClient,
    Preset,
    RoomType,
} from "matrix-js-sdk/src/matrix";

import createRoom, { type IOpts } from "../../createRoom";
import { createSpace } from "../../components/views/spaces/SpaceCreateMenu";
import { _t } from "../../languageHandler";
import { privateShouldBeEncrypted } from "../rooms";
import { waitForRoom } from "../room/waitForRoom";
import { giveServerAddress, publishServer, type ServerListing } from "./listServer";

/** Who a new server is for: friends join by invite, a community is open to anyone with the link. */
export type ServerAudience = "friends" | "community";

/** What the user chose for a new server. */
export interface CreateServerOptions {
    name: string;
    audience: ServerAudience;
    avatar?: File;
}

/** The rooms making up a newly created server. */
export interface CreatedServer {
    spaceId: string;
    textChannelId: string;
    voiceChannelId: string;
    /** Whether a community server made it into its homeserver's directory. Absent for friends servers. */
    listing?: ServerListing;
}

/** The step a server creation has reached, for progress messages. */
export type CreateServerStep = "server" | "channels";

/**
 * Create a server the way Discord does: a space holding one text channel and one voice channel, ready to talk in.
 * A community server and its channels are public; a friends server is invite only and its channels are open to
 * the server's members, who can read the channels' earlier messages.
 */
export async function createServer(
    client: MatrixClient,
    { name, audience, avatar }: CreateServerOptions,
    onStep?: (step: CreateServerStep) => void,
): Promise<CreatedServer> {
    const isPublic = audience === "community";

    onStep?.("server");
    // The address is added after creation, so a taken one cannot fail it.
    const spaceId = await createSpace(client, name, isPublic, undefined, undefined, avatar, {}, { andView: false });
    if (!spaceId) throw new Error("The server was not created");
    // Channels name their space as parent, so it has to be known locally first.
    const space = await waitForRoom(client, spaceId, (room) => room.isSpaceRoom());
    if (!space) throw new Error("The new server did not arrive from the homeserver");

    onStep?.("channels");
    // Each channel gets its own options: createRoom writes the room type, name and initial state into createOpts,
    // so a shared object would let one channel take the other's settings when they are created at the same time.
    const channel = (): IOpts => ({
        parentSpace: space,
        suggested: true,
        spinner: false,
        inlineErrors: true,
        andView: false,
        joinRule: isPublic ? undefined : JoinRule.Restricted,
        encryption: !isPublic && privateShouldBeEncrypted(client),
        // A channel's earlier messages stay readable to people added later, as in Discord: the homeserver serves
        // them, and whoever invites someone shares the keys to the encrypted ones. A community server's public
        // channels already show their history to anyone.
        historyVisibility: isPublic ? undefined : HistoryVisibility.Shared,
        createOpts: { preset: isPublic ? Preset.PublicChat : Preset.PrivateChat },
    });
    const [textChannelId, voiceChannelId] = await Promise.all([
        createRoom(client, { ...channel(), name: _t("desktop|create_server|text_channel_name") }),
        createRoom(client, {
            ...channel(),
            name: _t("desktop|create_server|voice_channel_name"),
            roomType: RoomType.UnstableCall,
        }),
    ]);
    if (!textChannelId || !voiceChannelId) throw new Error("The server's channels were not created");

    await waitForRoom(client, textChannelId, (room) => room.getMyMembership() === KnownMembership.Join);
    if (!isPublic) return { spaceId, textChannelId, voiceChannelId };

    // A community is only findable with an address and a directory entry. Neither is needed to use the server.
    await giveServerAddress(client, spaceId, name);
    const listing = await publishServer(client, spaceId);
    return { spaceId, textChannelId, voiceChannelId, listing };
}
