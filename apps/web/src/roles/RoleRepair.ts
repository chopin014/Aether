/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ClientEvent, type MatrixClient, type Room, SyncState } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { applyServerRoles, interruptedApplies, isApplying, needsWrite, planServerRoles } from "./applyRoles";
import { ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE } from "./roleEvents";
import { RoleStore, RoleStoreEvent } from "./RoleStore";

/** How long after the app opens to look, so the rooms' state has arrived and opening stays quick. */
const SETTLE_MS = 15_000;

/**
 * Finishes carrying a server's roles into its channels when that was cut short, such as by the app closing halfway
 * through a save, so channels don't keep their old permissions.
 *
 * It only acts on the user's own changes: an apply this device started and never finished, or a change to the roles
 * the user made last, perhaps on another device. Changes others made are theirs to apply, and the Roles page shows
 * anyone who manages roles which channels are out of date, so two managers' apps never race to write the same rooms.
 * Each server is repaired at most once per session.
 */
export class RoleRepair {
    private static internalInstance?: RoleRepair;

    public static get instance(): RoleRepair {
        RoleRepair.internalInstance ??= new RoleRepair();
        return RoleRepair.internalInstance;
    }

    private client?: MatrixClient;
    private settled = false;
    private settleTimer?: ReturnType<typeof setTimeout>;
    /** Servers already looked at this session, with their roles loaded. */
    private readonly checked = new Set<string>();
    /** Servers whose roles arrived after the first look, waiting for one. */
    private readonly pending = new Set<string>();
    private checking: Promise<void> = Promise.resolve();

    /** Start watching a client. Safe to call again with the same client. */
    public start(client: MatrixClient): void {
        if (this.client === client) return;
        this.stop();
        this.client = client;
        client.on(ClientEvent.Sync, this.onSync);
        RoleStore.instance.on(RoleStoreEvent.Changed, this.onRolesChanged);
        if (client.isInitialSyncComplete()) this.onSync(SyncState.Prepared);
    }

    public stop(): void {
        this.client?.off(ClientEvent.Sync, this.onSync);
        RoleStore.instance.off(RoleStoreEvent.Changed, this.onRolesChanged);
        clearTimeout(this.settleTimer);
        this.client = undefined;
        this.settled = false;
        this.settleTimer = undefined;
        this.checked.clear();
        this.pending.clear();
    }

    private onSync = (state: SyncState | null): void => {
        if (this.settled || this.settleTimer || (state !== SyncState.Prepared && state !== SyncState.Syncing)) return;
        this.settleTimer = setTimeout(() => {
            this.settled = true;
            const client = this.client;
            if (!client) return;
            this.queue(client.getRooms().filter((room) => room.isSpaceRoom()));
        }, SETTLE_MS);
    };

    /** A server's roles that arrive late, as with sliding sync, are looked at once they do. */
    private onRolesChanged = (spaceId: string): void => {
        if (!this.settled || this.checked.has(spaceId)) return;
        const space = this.client?.getRoom(spaceId);
        if (space) this.queue([space]);
    };

    /** Look at servers one at a time, so repairs don't add up against the homeserver's rate limit. */
    private queue(spaces: Room[]): void {
        const fresh = spaces.filter((space) => !this.checked.has(space.roomId) && !this.pending.has(space.roomId));
        fresh.forEach((space) => this.pending.add(space.roomId));
        for (const space of fresh) {
            this.checking = this.checking.then(async () => {
                this.pending.delete(space.roomId);
                await this.check(space);
            });
        }
    }

    private async check(space: Room): Promise<void> {
        const client = this.client;
        if (!client || this.checked.has(space.roomId) || space.getMyMembership() !== KnownMembership.Join) return;
        const roles = RoleStore.instance.rolesOf(space);
        // Roles not loaded or not set up: look again if they arrive.
        if (!roles.hasRoles && roles.everyone.sender === undefined) return;
        this.checked.add(space.roomId);

        const me = client.getSafeUserId();
        if (isApplying(space.roomId) || !this.isMyUnfinishedChange(space, me)) return;
        if (!planServerRoles(client, space, roles).some(needsWrite)) return;
        logger.info(`Finishing applying the roles of ${space.roomId}`);
        try {
            const result = await applyServerRoles(client, space);
            if (result.failed.length) {
                logger.warn(`${result.failed.length} rooms of ${space.roomId} still don't match their roles`);
            }
        } catch (error) {
            logger.warn(`Could not finish applying the roles of ${space.roomId}`, error);
        }
    }

    /** Whether the roles' last change is the user's: one this device didn't finish applying, or their latest edit. */
    private isMyUnfinishedChange(space: Room, me: string): boolean {
        if (interruptedApplies(me).includes(space.roomId)) return true;
        const events = [ROLE_EVENT_TYPE, ROLE_MEMBER_EVENT_TYPE].flatMap((type) =>
            space.currentState.getStateEvents(type),
        );
        const latest = events.reduce<(typeof events)[number] | undefined>(
            (newest, event) => (!newest || event.getTs() > newest.getTs() ? event : newest),
            undefined,
        );
        return latest?.getSender() === me;
    }
}
