/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useEffect, useState } from "react";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { type ActivitySource } from "./ActivitySource";
import { InMemoryActivitySource } from "./InMemoryActivitySource";
import { loadDemoActivities } from "./demoActivities";
import { type UserActivity } from "./UserActivity";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { SDKContextClass } from "../../contexts/SDKContextClass";

/** Developer helpers on `window.mxActivities`, for trying the activity screens by hand. */
export interface ActivityDevtools {
    source: InMemoryActivitySource;
    /** Give members of a room (the one being viewed by default) sample activities. */
    loadDemo(roomId?: string): void;
}

let current: ActivitySource | undefined;

function localStorageOrUndefined(): Storage | undefined {
    try {
        return window.localStorage;
    } catch {
        // Private windows and blocked site data throw on access.
        return undefined;
    }
}

/**
 * The activity source the screens read. Until detection and the Matrix transport plug in their own, this is an
 * in-memory source that keeps the person's choices on this device.
 */
export function getActivitySource(): ActivitySource {
    if (!current) {
        const memory = new InMemoryActivitySource({
            storage: localStorageOrUndefined(),
            ownUserId: () => MatrixClientPeg.get()?.getUserId(),
        });
        current = memory;
        window.mxActivities = {
            source: memory,
            loadDemo: (roomId?: string): void => {
                const client = MatrixClientPeg.safeGet();
                const id = roomId ?? SDKContextClass.instance.roomViewStore.getRoomId();
                const room = id ? client.getRoom(id) : null;
                const userIds = (room?.getMembersWithMembership(KnownMembership.Join) ?? [])
                    .map((member) => member.userId)
                    .slice(0, 12);
                loadDemoActivities(memory, userIds.length ? userIds : [client.getSafeUserId()]);
            },
        };
    }
    return current;
}

/**
 * Use another source, such as the desktop host's detector with the Matrix transport, which plugs in here.
 * @public
 */
export function setActivitySource(source: ActivitySource | undefined): void {
    current = source;
}

const NO_ACTIVITIES: UserActivity[] = [];

/** A person's current activities, kept up to date. Returns an empty list when `userId` is undefined. */
export function useUserActivities(userId: string | undefined, source?: ActivitySource): UserActivity[] {
    const activitySource = userId ? (source ?? getActivitySource()) : undefined;
    const [activities, setActivities] = useState<UserActivity[]>(() =>
        userId && activitySource ? activitySource.getActivities(userId) : NO_ACTIVITIES,
    );
    useEffect(() => {
        if (!userId || !activitySource) {
            setActivities(NO_ACTIVITIES);
            return;
        }
        let timer: number | undefined;
        const refresh = (): void => {
            const list = activitySource.getActivities(userId);
            setActivities(list.length ? list : NO_ACTIVITIES);
            window.clearTimeout(timer);
            // An activity leaves the list when it expires, even if nothing else changes.
            const next = Math.min(...list.map((activity) => activity.expiresAt));
            timer = Number.isFinite(next) ? window.setTimeout(refresh, Math.max(0, next - Date.now()) + 50) : undefined;
        };
        refresh();
        const unsubscribe = activitySource.subscribe((changed) => {
            if (changed.includes(userId)) refresh();
        });
        return () => {
            unsubscribe();
            window.clearTimeout(timer);
        };
    }, [userId, activitySource]);
    return activities;
}
