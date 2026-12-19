import { logger } from "matrix-js-sdk/src/logger";
import { EventType, KnownMembership, type MatrixClient, type Room, RoomType } from "matrix-js-sdk/src/matrix";

import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import Modal from "../../Modal";
import SettingsStore from "../../settings/SettingsStore";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { ChooseServerChannelsDialog } from "../../components/views/dialogs/ChooseServerChannelsDialog";
import { waitForRoom } from "../room/waitForRoom";
import { UnjoinedChannelsStore } from "../../stores/spaces/UnjoinedChannelsStore";
import { PendingServersStore } from "../../stores/spaces/PendingServersStore";
import { type IOOBData } from "../../stores/ThreepidInviteStore";
import {
    joinChannels,
    joinChannelsUntilHeldBack,
    listServerChildren,
    type JoinChannelsResult,
    type ServerChannel,
    type ServerChildren,
} from "./serverChannels";

/**
 * Servers with at most this many channels have them all joined at once, unless the user turned that off. Synapse
 * lets a user join 10 rooms at once by default and joining the server took one, so more would make the user wait.
 */
export const JOIN_ALL_LIMIT = 9;

/**
 * The channels ticked when the picker opens: all of a small server's, otherwise the ones the server suggests, or
 * just its first text and voice channel when it suggests none.
 */
export function defaultChannelSelection(channels: ServerChannel[]): Set<string> {
    if (channels.length <= JOIN_ALL_LIMIT) return new Set(channels.map((channel) => channel.roomId));
    const suggested = channels.filter((channel) => channel.suggested);
    const picks = suggested.length
        ? suggested
        : [channels.find((channel) => channel.kind === "text"), channels.find((channel) => channel.kind === "voice")];
    return new Set(picks.filter((channel) => !!channel).map((channel) => channel.roomId));
}

/**
 * Open the first text channel that was just joined, but only while the user is still looking at the server itself:
 * joining runs in the background and must not pull them away from somewhere they went meanwhile.
 */
export async function openFirstChannel(
    client: MatrixClient,
    spaceId: string,
    channels: ServerChannel[],
    joined: string[],
): Promise<void> {
    const first = channels.find((channel) => channel.kind === "text" && joined.includes(channel.roomId));
    if (!first) return;
    const room = await waitForRoom(
        client,
        first.roomId,
        (candidate) => candidate.getMyMembership() === KnownMembership.Join,
        15_000,
    );
    if (!room || SDKContextClass.instance.roomViewStore.getRoomId() !== spaceId) return;
    defaultDispatcher.dispatch<ViewRoomPayload>({
        action: Action.ViewRoom,
        room_id: first.roomId,
        metricsTrigger: undefined,
    });
}

/** How long a lookup started alongside a join is used for that join; past this the join looks the server up again. */
const LOOKUP_KEPT_MS = 60_000;

/** Lookups of rooms being joined, started alongside the join, by room id. */
const lookUpsWhileJoining = new Map<
    string,
    { client: MatrixClient; startedAt: number; lookUp: Promise<ServerChildren> }
>();

/** Whether one of the user's servers lists the room as a channel, so it is a channel rather than a server to join. */
function isChannelOfJoinedServer(client: MatrixClient, roomId: string): boolean {
    return client
        .getRooms()
        .some(
            (room) =>
                room.isSpaceRoom() &&
                room.getMyMembership() === KnownMembership.Join &&
                !!room.currentState.getStateEvents(EventType.SpaceChild, roomId),
        );
}

/** Whether the user is in a room the client has. */
const isIn = (room: Room | null): boolean => room?.getMyMembership() === KnownMembership.Join;

/** Whether a joined server has arrived from the homeserver, so the rail can list it. */
const hasArrived = (room: Room): boolean =>
    room.getMyMembership() === KnownMembership.Join && !!room.currentState.getStateEvents(EventType.RoomCreate, "");

/**
 * Start looking up what a room being joined holds, in case it is a server, so that its channels are known by the time
 * the join goes through rather than one round trip after it. Servers the user can see before joining, such as public
 * ones, answer; for the others, and for servers that keep some channels to their members, the lookup is made again
 * once they are joined. Rooms the user is already in, and channels of the user's servers, are not looked up.
 *
 * A room known to be a server, from where the user found it or from the lookup, is shown in the server rail as being
 * joined until it arrives.
 * @param client - The client joining.
 * @param roomId - The room being joined.
 * @param known - What the room was shown as where the user found it, if anything.
 */
export function lookUpWhileJoining(client: MatrixClient, roomId: string, known?: IOOBData): void {
    const now = Date.now();
    for (const [id, entry] of lookUpsWhileJoining) {
        if (now - entry.startedAt > LOOKUP_KEPT_MS) lookUpsWhileJoining.delete(id);
    }
    // A room the client has but the user is not in, such as a server they left or are invited to, is joined anew.
    const cached = client.getRoom(roomId);
    if (!roomId.startsWith("!") || isIn(cached) || isChannelOfJoinedServer(client, roomId)) return;
    if (known?.roomType === RoomType.Space || cached?.isSpaceRoom()) {
        PendingServersStore.instance.add({
            roomId,
            name: known?.name || cached?.name || roomId,
            avatarUrl: known?.avatarUrl ?? cached?.getMxcAvatarUrl() ?? undefined,
        });
    }
    const lookUp = listServerChildren(client, roomId);
    lookUpsWhileJoining.set(roomId, { client, startedAt: now, lookUp });
    lookUp.then(
        (children) => {
            // Only while the join is still waiting: once it went through or failed, the join flow has taken over.
            if (!children.isServer || lookUpsWhileJoining.get(roomId)?.lookUp !== lookUp) return;
            if (isIn(client.getRoom(roomId))) return;
            PendingServersStore.instance.add({
                roomId,
                name: children.name || known?.name || roomId,
                avatarUrl: children.avatarUrl ?? known?.avatarUrl,
            });
        },
        // A failure is seen, and answered with a new lookup, by the join that uses it.
        () => {},
    );
}

/**
 * Undo what started alongside a join that failed: the server leaves the rail again.
 * @param roomId - The room whose join failed.
 */
export function onServerJoinFailed(roomId: string): void {
    lookUpsWhileJoining.delete(roomId);
    PendingServersStore.instance.remove(roomId);
}

/** What a server just joined holds: from the lookup started alongside the join if it answered, otherwise looked up now. */
async function lookUpJoinedServer(client: MatrixClient, spaceId: string): Promise<ServerChildren> {
    const early = lookUpsWhileJoining.get(spaceId);
    lookUpsWhileJoining.delete(spaceId);
    if (early?.client === client && Date.now() - early.startedAt <= LOOKUP_KEPT_MS) {
        try {
            const children = await early.lookUp;
            // A server that hid itself, or some of its channels, from someone outside it is asked again now that
            // they are in it.
            if (children.isServer !== undefined && !children.unlisted) return children;
        } catch {
            // Looked up again below, now that the user can see the server.
        }
    }
    return listServerChildren(client, spaceId);
}

/**
 * Open a channel that was just joined, but only while the user is still looking at the server itself. Sync may not
 * have brought the channel yet: the room view shows the join going on until it does.
 */
function openJoinedChannel(spaceId: string, roomId: string): void {
    if (SDKContextClass.instance.roomViewStore.getRoomId() !== spaceId) return;
    defaultDispatcher.dispatch<ViewRoomPayload>({
        action: Action.ViewRoom,
        room_id: roomId,
        joining: true,
        metricsTrigger: undefined,
    });
}

/**
 * After the user joins a server, join its channels as Discord does: every channel of a small server straight away,
 * or a picker for a large one. Joining a room that turns out not to be a server does nothing.
 *
 * Nothing here waits for sync to bring the server: its hierarchy says whether it is one and which channels it has,
 * the channels are joined as soon as the server is, and the first text channel opens the moment it is joined.
 */
export async function onServerJoined(client: MatrixClient, spaceId: string): Promise<void> {
    const pending = PendingServersStore.instance;
    if (pending.has(spaceId)) {
        // Shown in the rail as being joined until the server itself is there to show.
        void waitForRoom(client, spaceId, hasArrived).finally(() => pending.remove(spaceId));
    }
    let children: ServerChildren;
    try {
        children = await lookUpJoinedServer(client, spaceId);
    } catch (error) {
        logger.warn("Could not list the channels of a joined server", error);
        return;
    }
    if (!children.isServer) {
        pending.remove(spaceId);
        return;
    }
    // The channel list shows these as soon as the server arrives, without looking them up again.
    UnjoinedChannelsStore.instance.remember(client, spaceId, children);
    const { channels } = children;
    if (channels.length === 0) return;

    if (channels.length <= JOIN_ALL_LIMIT && SettingsStore.getValue("Spaces.joinAllChannels")) {
        // Joins go in the server's order, so the first text channel is among the first joined, held back or not.
        const first = channels.find((channel) => channel.kind === "text");
        let opened = false;
        let allJoined: Promise<JoinChannelsResult> | undefined;
        await joinChannelsUntilHeldBack(client, channels, (...args) => (allJoined = joinChannels(...args)), {
            onJoined: (roomId) => {
                if (roomId !== first?.roomId) return;
                opened = true;
                openJoinedChannel(spaceId, roomId);
            },
        });
        // If the first text channel could not be joined, such as one the user is banned from, open the first text
        // channel that was, once every join is done. That may be after this returns, when the joins were held back.
        void allJoined?.then(
            ({ joined }) => {
                if (opened) return;
                const fallback = channels.find((channel) => channel.kind === "text" && joined.includes(channel.roomId));
                if (fallback) openJoinedChannel(spaceId, fallback.roomId);
            },
            (error) => logger.warn("Could not join the channels of a joined server", error),
        );
        return;
    }
    // The picker shows the server itself, so it waits for sync to bring it.
    const space = await waitForRoom(client, spaceId, hasArrived);
    if (!space?.isSpaceRoom()) return;
    Modal.createDialog(ChooseServerChannelsDialog, { client, space, channels });
}
