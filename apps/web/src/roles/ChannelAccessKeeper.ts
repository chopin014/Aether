/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    ClientEvent,
    EventType,
    KnownMembership,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomEvent,
    RoomStateEvent,
    SyncState,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import SettingsStore from "../settings/SettingsStore";
import { applyServerRoles, planServerRoles } from "./applyRoles";
import { hasAccessWork } from "./channelAccess";
import { RoleStore } from "./RoleStore";
import { serverOfRoom } from "../utils/serverNickname";
import { joinRateLimit } from "../utils/servers/serverChannels";

/**
 * How long to wait, at most, before letting people in or out. Each app able to do it waits a different random time,
 * so the first does it and the others then find nothing left to do.
 */
const SPREAD_MS = 10_000;

/** Further attempts at accepting an invite that failed for a passing reason, such as the network. */
const ACCEPT_RETRIES = 2;

/**
 * Keeps private channels to the people who may view them, between role changes.
 *
 * Whoever changes roles or a channel's overrides lets people in and out at once (see applyRoles). This covers what
 * happens later: someone joins the server who may view a private channel, so the app of someone online who manages
 * roles invites them; and the invited member's own Aether accepts an invite to a channel of a server they are in, sent
 * by someone who manages its roles, so the channel just shows up, as on Discord.
 */
export class ChannelAccessKeeper {
    private static internalInstance?: ChannelAccessKeeper;

    public static get instance(): ChannelAccessKeeper {
        ChannelAccessKeeper.internalInstance ??= new ChannelAccessKeeper();
        return ChannelAccessKeeper.internalInstance;
    }

    private client?: MatrixClient;
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
    /** Rooms where someone joined since they were last looked at, gathered so a burst of joins is read once. */
    private readonly joinedIn = new Set<string>();
    private joinTimer?: ReturnType<typeof setTimeout>;
    private readonly accepting = new Set<string>();
    private scannedInvites = false;

    /** Start following a client. Safe to call again with the same client. */
    public start(client: MatrixClient): void {
        if (this.client === client) return;
        this.stop();
        this.client = client;
        client.on(RoomStateEvent.Events, this.onStateEvent);
        client.on(RoomEvent.MyMembership, this.onMyMembership);
        client.on(ClientEvent.Sync, this.onSync);
        if (client.isInitialSyncComplete()) this.acceptPendingInvites(client);
    }

    public stop(): void {
        this.client?.off(RoomStateEvent.Events, this.onStateEvent);
        this.client?.off(RoomEvent.MyMembership, this.onMyMembership);
        this.client?.off(ClientEvent.Sync, this.onSync);
        this.timers.forEach((timer) => clearTimeout(timer));
        this.timers.clear();
        clearTimeout(this.joinTimer);
        this.joinTimer = undefined;
        this.joinedIn.clear();
        this.accepting.clear();
        this.scannedInvites = false;
        this.client = undefined;
    }

    private readonly onSync = (state: SyncState): void => {
        const client = this.client;
        if (client && (state === SyncState.Prepared || state === SyncState.Syncing)) this.acceptPendingInvites(client);
    };

    /** Someone joined a server, or one of its channels: a private channel may now need them in or out. */
    private readonly onStateEvent = (event: MatrixEvent): void => {
        const client = this.client;
        if (!client || event.getType() !== EventType.RoomMember) return;
        if (event.getContent().membership !== KnownMembership.Join || event.getStateKey() === client.getSafeUserId()) {
            return;
        }
        // Loading a large server's members sends thousands of these at once; the rooms are looked at together.
        const roomId = event.getRoomId();
        if (roomId) this.joinedIn.add(roomId);
        this.joinTimer ??= setTimeout(this.onJoins, 0);
    };

    private readonly onJoins = (): void => {
        this.joinTimer = undefined;
        const client = this.client;
        if (!client) return;
        const spaces = new Set<Room>();
        for (const roomId of this.joinedIn) {
            const room = client.getRoom(roomId);
            const space = room && serverOfRoom(client, room);
            if (space) spaces.add(space);
        }
        this.joinedIn.clear();
        spaces.forEach((space) => this.schedule(space));
    };

    private readonly onMyMembership = (room: Room, membership: string): void => {
        const client = this.client;
        if (client && membership === KnownMembership.Invite) void this.accept(client, room);
    };

    private schedule(space: Room): void {
        if (this.timers.has(space.roomId)) return;
        this.timers.set(
            space.roomId,
            setTimeout(() => void this.check(space), Math.random() * SPREAD_MS),
        );
    }

    private async check(space: Room): Promise<void> {
        this.timers.delete(space.roomId);
        const client = this.client;
        if (!client || space.getMyMembership() !== KnownMembership.Join) return;
        const roles = RoleStore.instance.rolesOf(space);
        // Left to people who manage roles, whom a private channel's invites are kept to, so not every member's app
        // tries at once.
        if (!roles.serverPermissions(client.getSafeUserId()).has("manage_roles")) return;
        const plans = planServerRoles(client, space, roles, Date.now(), { accessOnly: true });
        if (!plans.some((plan) => hasAccessWork(plan.access))) return;
        try {
            await applyServerRoles(client, space, undefined, undefined, { accessOnly: true });
        } catch (error) {
            logger.warn(`Could not let members into the private channels of ${space.roomId}`, error);
        }
    }

    private acceptPendingInvites(client: MatrixClient): void {
        if (this.scannedInvites) return;
        this.scannedInvites = true;
        for (const room of client.getRooms()) {
            if (room.getMyMembership() === KnownMembership.Invite) void this.accept(client, room);
        }
    }

    /**
     * Join a channel the user was invited to, if it belongs to a server they are in and whoever invited them manages
     * that server's roles: that is a private channel opening to them, not an invite to weigh up.
     */
    private async accept(client: MatrixClient, room: Room): Promise<void> {
        if (this.accepting.has(room.roomId) || room.isSpaceRoom()) return;
        if (!SettingsStore.getValue("feature_desktop_shell") || !SettingsStore.getValue("Spaces.joinAllChannels"))
            return;
        const me = client.getSafeUserId();
        const inviter = room.currentState.getStateEvents(EventType.RoomMember, me)?.getSender();
        const space = serverOfRoom(client, room);
        if (!inviter || !space) return;
        if (space.getMember(inviter)?.membership !== KnownMembership.Join) return;
        if (!RoleStore.instance.rolesOf(space).serverPermissions(inviter).has("manage_roles")) return;
        const via = space.currentState.getStateEvents(EventType.SpaceChild, room.roomId)?.getContent().via;

        this.accepting.add(room.roomId);
        try {
            for (let failures = 0; ;) {
                if (joinRateLimit.holding) await joinRateLimit.wait();
                if (this.client !== client || room.getMyMembership() !== KnownMembership.Invite) return;
                try {
                    await client.joinRoom(room.roomId, { viaServers: Array.isArray(via) ? via : undefined });
                    return;
                } catch (error) {
                    if (joinRateLimit.hold(error)) continue;
                    if (++failures > ACCEPT_RETRIES) {
                        logger.warn(`Could not join the private channel ${room.roomId}`, error);
                        return;
                    }
                    await new Promise((resolve) => setTimeout(resolve, 1000 * 3 ** failures));
                }
            }
        } finally {
            this.accepting.delete(room.roomId);
        }
    }
}
