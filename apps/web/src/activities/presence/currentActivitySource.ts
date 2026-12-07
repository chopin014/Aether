/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useEffect, useState } from "react";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { type ActivitySource } from "./ActivitySource";
import { InMemoryActivitySource } from "./InMemoryActivitySource";
import { loadDemoActivities, type DemoTarget } from "./demoActivities";
import { type UserActivity } from "./UserActivity";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import SettingsStore from "../../settings/SettingsStore";
import { MatrixActivitySource } from "../MatrixActivitySource";
import { CallStore } from "../../stores/CallStore";
import { StreamRequests } from "../streaming/StreamRequests";
import { hideStreamRequestToast, showStreamRequestToast } from "../streaming/streamRequestToast";

/** Developer helpers on `window.mxActivities`, for trying the activity screens by hand. */
export interface ActivityDevtools {
    source: ActivitySource;
    /** Give members of a room (the one being viewed by default) sample activities. */
    loadDemo(roomId?: string): void;
}

let current: ActivitySource | undefined;
/** A source set with {@link setActivitySource} (tests, other hosts) wins over the automatic choice. */
let override: ActivitySource | undefined;
let matrixSource: MatrixActivitySource | undefined;
let streamRequests: StreamRequests | undefined;
let flagWatcher: string | undefined;

function localStorageOrUndefined(): Storage | undefined {
    try {
        return window.localStorage;
    } catch {
        // Private windows and blocked site data throw on access.
        return undefined;
    }
}

/** Start or stop detection, sending and stream requests with the activities feature, so nothing runs while it is off. */
function applyFeatureFlag(): void {
    if (!matrixSource) return;
    if (SettingsStore.getValue("feature_activities")) {
        matrixSource.start();
        streamRequests?.start();
    } else {
        streamRequests?.stop();
        void matrixSource.stop();
    }
}

/** Demo data for the developer console: the real source puts it in its received store, the memory one keeps it. */
function demoTarget(source: ActivitySource): DemoTarget {
    if (source instanceof MatrixActivitySource) {
        return {
            setActivities: (userId, activities) => source.transport.injectForTesting(userId, activities),
            setRecent: (userId, entries) =>
                source.transport.injectForTesting(userId, source.transport.getActivities(userId), entries),
        };
    }
    return source as InMemoryActivitySource;
}

/**
 * The activity source the screens read. With a signed-in client this is the real source (desktop detection, account
 * data settings, encrypted to-device transport), started only while the activities feature is on. Without a client
 * (tests, stories) it is an in-memory source.
 */
export function getActivitySource(): ActivitySource {
    if (override) return override;
    const client = MatrixClientPeg.get();
    if (client && matrixSource?.client !== client) {
        // A new session (login, account switch): stop the old one so it sends a last empty update.
        streamRequests?.stop();
        void matrixSource?.stop();
        const onlySignedDevices = (): boolean => SettingsStore.getValue("feature_exclude_insecure_devices");
        const source = new MatrixActivitySource({
            client,
            desktop: window.electron?.activities,
            storage: localStorageOrUndefined(),
            onlySignedDevices,
        });
        matrixSource = source;
        streamRequests = new StreamRequests({
            client,
            callStore: CallStore.instance,
            desktop: window.electron?.activities,
            streamableGameFor: (userId, gameKey) => source.streamableGameFor(userId, gameKey),
            show: showStreamRequestToast,
            hide: hideStreamRequestToast,
            onlySignedDevices,
        });
        current = matrixSource;
        flagWatcher ??= SettingsStore.watchSetting("feature_activities", null, applyFeatureFlag);
        applyFeatureFlag();
    }
    if (!current) {
        current = new InMemoryActivitySource({
            storage: localStorageOrUndefined(),
            ownUserId: () => MatrixClientPeg.get()?.getUserId(),
        });
    }
    const source = current;
    window.mxActivities = {
        source,
        loadDemo: (roomId?: string): void => {
            const peg = MatrixClientPeg.safeGet();
            const id = roomId ?? SDKContextClass.instance.roomViewStore.getRoomId();
            const room = id ? peg.getRoom(id) : null;
            const userIds = (room?.getMembersWithMembership(KnownMembership.Join) ?? [])
                .map((member) => member.userId)
                .filter((userId) => userId !== peg.getUserId())
                .slice(0, 12);
            loadDemoActivities(demoTarget(source), userIds.length ? userIds : [peg.getSafeUserId()]);
        },
    };
    return source;
}

/**
 * The session is ending (logout, a locked or soft-logged-out session): stop detection and sending now, rather than
 * when the next session first asks for a source. The next {@link getActivitySource} starts afresh.
 */
export async function stopActivitySource(): Promise<void> {
    const source = matrixSource;
    streamRequests?.stop();
    streamRequests = undefined;
    matrixSource = undefined;
    current = undefined;
    await source?.stop();
}

/** "Ask to stream" for the signed-in session, or undefined before a session exists or with another source in use. */
export function getStreamRequests(): StreamRequests | undefined {
    getActivitySource();
    return override ? undefined : streamRequests;
}

/**
 * Use another source, such as the desktop host's detector with the Matrix transport, which plugs in here.
 * @public
 */
export function setActivitySource(source: ActivitySource | undefined): void {
    override = source;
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
