/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { applyServerRoles, needsWrite, planServerRoles } from "./applyRoles";
import { readTimeoutUntil, TIMEOUT_EVENT_TYPE } from "./roleEvents";
import { powerLevelsOf, RoleStore, RoleStoreEvent } from "./RoleStore";
import { roomsOfServer } from "../utils/serverNickname";

/**
 * Up to how long to wait before writing. Each app able to write waits a different random time, so the first carries
 * the timeout out and the others then find nothing left to do.
 */
const SPREAD_MS = 10_000;

/** Timers can't wait longer than this; a timeout further off is looked at again then. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Carries timeouts into a server's rooms and lifts them when they end.
 *
 * Lowering someone's level takes the power to change a room's levels, which Timeout Members alone doesn't give: in
 * Matrix it would also let them change anyone's level below theirs. So a moderator may record a timeout, the timed-out
 * member's own Aether holds back at once, and the app of whoever is online with that power (an owner, or someone who
 * manages roles) writes it into the rooms, where the homeserver then enforces it. Matrix has no timer of its own
 * either, so the same apps lift a timeout once it ends, or as soon as one opens Aether after that.
 */
export class TimeoutKeeper {
    private static internalInstance?: TimeoutKeeper;

    public static get instance(): TimeoutKeeper {
        TimeoutKeeper.internalInstance ??= new TimeoutKeeper();
        return TimeoutKeeper.internalInstance;
    }

    private client?: MatrixClient;
    private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

    /** Start watching a client's servers. Safe to call again with the same client. */
    public start(client: MatrixClient): void {
        if (this.client === client) return;
        this.stop();
        this.client = client;
        RoleStore.instance.on(RoleStoreEvent.Changed, this.onRolesChanged);
        for (const room of client.getRooms()) if (room.isSpaceRoom()) this.schedule(room);
    }

    public stop(): void {
        RoleStore.instance.off(RoleStoreEvent.Changed, this.onRolesChanged);
        this.timers.forEach((timer) => clearTimeout(timer));
        this.timers.clear();
        this.client = undefined;
    }

    private onRolesChanged = (spaceId: string): void => {
        const space = this.client?.getRoom(spaceId);
        if (space) this.schedule(space);
    };

    /** Write now if a timeout isn't in force as it should be, and set a timer for when the next one ends. */
    private schedule(space: Room): void {
        clearTimeout(this.timers.get(space.roomId));
        this.timers.delete(space.roomId);
        const client = this.client;
        if (!client || space.getMyMembership() !== KnownMembership.Join) return;
        const now = Date.now();
        const spread = Math.random() * SPREAD_MS;
        if (this.isOutOfStep(client, space, now)) {
            this.timers.set(
                space.roomId,
                setTimeout(() => void this.write(space), spread),
            );
            return;
        }
        const next = RoleStore.instance.rolesOf(space).nextTimeoutEnd(now);
        if (next === undefined) return;
        this.timers.set(
            space.roomId,
            setTimeout(() => void this.write(space), Math.min(next - now + spread, MAX_TIMER_MS)),
        );
    }

    /**
     * Whether, in a room whose levels the user may change, someone timed out isn't below everyone yet, or someone
     * whose timeout ended still is. A role can also put people below everyone, so the rooms are then compiled to see
     * whether anything is really left to change.
     */
    private isOutOfStep(client: MatrixClient, space: Room, now: number): boolean {
        const active = RoleStore.instance.rolesOf(space).timedOutMembers(now);
        const ended = space.currentState
            .getStateEvents(TIMEOUT_EVENT_TYPE)
            .filter((event) => {
                const until = readTimeoutUntil(event.getContent());
                return until !== undefined && until <= now;
            })
            .map((event) => event.getStateKey()!);
        if (!active.length && !ended.length) return false;
        const me = client.getSafeUserId();
        return roomsOfServer(client, space).some((room) => {
            if (!room.currentState.maySendStateEvent(EventType.RoomPowerLevels, me)) return false;
            const users = powerLevelsOf(room).users ?? {};
            return (
                active.some((userId) => (users[userId] ?? 0) >= 0) || ended.some((userId) => (users[userId] ?? 0) < 0)
            );
        });
    }

    private async write(space: Room): Promise<void> {
        this.timers.delete(space.roomId);
        const client = this.client;
        if (!client) return;
        if (planServerRoles(client, space).some(needsWrite)) {
            try {
                await applyServerRoles(client, space);
            } catch (error) {
                logger.warn(`Could not carry out the timeouts of ${space.roomId}`, error);
            }
        }
        // Set the timer for the next timeout to end, without writing again for what was just written.
        if (this.client !== client) return;
        const now = Date.now();
        const next = RoleStore.instance.rolesOf(space).nextTimeoutEnd(now);
        if (next === undefined) return;
        this.timers.set(
            space.roomId,
            setTimeout(() => void this.write(space), Math.min(next - now + Math.random() * SPREAD_MS, MAX_TIMER_MS)),
        );
    }
}
