/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/*
 * Sliding Sync Architecture - MSC https://github.com/matrix-org/matrix-spec-proposals/pull/3575
 *
 * This is a holistic summary of the changes made to Element-Web / React SDK / JS SDK to enable sliding sync.
 * This summary will hopefully signpost where developers need to look if they want to make changes to this code.
 *
 * At the lowest level, the JS SDK contains an HTTP API wrapper function in client.ts. This is used by
 * a SlidingSync class in JS SDK, which contains code to handle list operations (INSERT/DELETE/SYNC/etc)
 * and contains the main request API bodies, but has no code to control updating JS SDK structures: it just
 * exposes an EventEmitter to listen for updates. When MatrixClient.startClient is called, callers need to
 * provide a SlidingSync instance as this contains the main request API params (timeline limit, required state,
 * how many lists, etc).
 *
 * The SlidingSyncSdk INTERNAL class in JS SDK attaches listeners to SlidingSync to update JS SDK Room objects,
 * and it conveniently exposes an identical public API to SyncApi (to allow it to be a drop-in replacement).
 *
 * At the highest level, SlidingSyncManager contains mechanisms to tell UI lists which rooms to show,
 * and contains the core request API params used in Element-Web. It does this by listening for events
 * emitted by the SlidingSync class and by modifying the request API params on the SlidingSync class.
 *
 *    (entry point)                     (updates JS SDK)
 *  SlidingSyncManager                   SlidingSyncSdk
 *       |                                     |
 *       +------------------.------------------+
 *         listens          |          listens
 *                     SlidingSync
 *                     (sync loop,
 *                      list ops)
 */

import {
    type MatrixClient,
    type IContent,
    type MatrixEvent,
    ClientEvent,
    EventType,
    type Room,
    RoomEvent,
    RoomStateEvent,
    RoomType,
    SyncState,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { sortBy } from "lodash";

import {
    type MSC3575Filter,
    type MSC3575List,
    type MSC3575RoomData,
    type MSC3575RoomSubscription,
    type MSC3575SlidingSyncResponse,
    MSC3575_STATE_KEY_LAZY,
    MSC3575_STATE_KEY_ME,
    SlidingSync,
    SlidingSyncEvent,
    type SlidingSyncResume,
    SlidingSyncState,
    type SlidingSyncSnapshot,
} from "matrix-js-sdk/src/sliding-sync";
import { logger } from "matrix-js-sdk/src/logger";
import { DEFAULT_EXPIRE_DURATION } from "matrix-js-sdk/src/matrixrtc";
import { sleep } from "matrix-js-sdk/src/utils";

import SettingsStore from "./settings/SettingsStore";
import { getChildOrder } from "./stores/spaces/childOrder";

import {
    CATALOG_STATE,
    ENCRYPTED_SUBSCRIPTION,
    NO_LABS,
    RoomSubscriptionName,
    roomStateProfiles,
    type RoomStateProfiles,
    SPACE_LIST_STATE,
} from "./sliding-sync/roomStateProfiles";
import { RoomSubscriptionLeases, type RoomSubscriptionLease } from "./sliding-sync/RoomSubscriptionLeases";
import {
    RoomStateDemands,
    type RoomStateDemand,
    type RoomStateDemandKind,
    type RoomStateSelector,
    RoomStateUnavailableError,
    requiredStateCovers,
    requiredStateFor,
    requiredStateIncludes,
} from "./sliding-sync/RoomStateDemands";
import { SlidingSyncCache } from "./sliding-sync/SlidingSyncCache";
import { type AnsweredLists, type ResumeCheckpoint, type ResumeContext } from "./sliding-sync/ResumeCheckpoint";
import { ResumeSession } from "./sliding-sync/ResumeSession";
import { CheckpointResponses } from "./sliding-sync/CheckpointResponses";
import { HistoryAnchorRepair } from "./sliding-sync/HistoryAnchorRepair";
import { NotificationCountEngine } from "./sliding-sync/notification-counts/NotificationCountEngine";
import { markStartup } from "./performance/StartupTimings";

// how long to long poll for
const SLIDING_SYNC_TIMEOUT_MS = 20 * 1000;

// Most rooms are listed with only their latest event: enough for the room list, and small enough to list every room
// quickly. The rooms someone is most likely to open next get more, through the "recent" lists and subscriptions.
const LIST_TIMELINE_LIMIT = 1;

// The last events of a voice channel are mostly people joining and leaving its call. The server sends the member of each
// event's sender along, without whom someone in the call is not shown.
const CALLS_TIMELINE_LIMIT = 10;

// The most recently active rooms are listed with enough history to open them before a subscription returns.
const RECENT_TIMELINE_LIMIT = 20;
const RECENT_ROOMS = 20;

// Rooms are listed in batches of this size, after the first page of each list.
const SPIDER_BATCH_SIZE = 100;
const SPIDER_GAP_MS = 50;

// Changes to subscriptions nobody is waiting for are sent together, at most this often. Each change interrupts the
// long poll, so pointing at rooms or switching Spaces quickly must not send a request each.
const SUBSCRIPTION_BATCH_MS = 150;

// How long to wait for a room nobody has seen before letting the room view show what it can.
const ROOM_DISCOVERY_TIMEOUT_MS = 10_000;

// The channels of the Space someone is looking at are subscribed, so they appear before the whole account is
// listed. They are read from the Space's own state: homeservers do not filter lists by Space, and Synapse fails the
// whole request when asked to.
const MAX_SPACE_CHANNELS = 200;
// How many of a Space tree's children are looked at, so a huge Space costs little each time it changes.
const MAX_SPACE_TREE_VISITS = 1000;
// Of those channels, at most this many hold a subscription of their own at once, in the Space's order. Every request
// carries every subscription in full, as the server keeps none from one request to the next, so each one costs
// bytes on every request: the others wait for the lists to reach them.
const MAX_CHANNEL_INTERESTS = 32;
// Channels nobody has seen are asked about this many at a time, counting those still waiting for an answer.
const MAX_DISCOVERIES = 8;
// The bytes a request's room subscriptions and lists are kept under, by holding back the open Space's channels.
const REQUEST_BUDGET_BYTES = 64 * 1024;
// The most room subscriptions a request carries, as MSC4186 allows.
const MAX_ROOM_SUBSCRIPTIONS = 100;
// Changes to the Space tree outside a sync response, such as rooms restored from this device, are read after this
// pause, so a burst of them costs one walk.
const SPACE_TREE_SETTLE_MS = 50;
// A response still being applied after this long is treated as over: its processing failed or the connection stopped.
const RESPONSE_STALL_MS = 15_000;

/** How a room someone opened was found. */
export type RoomVisibility =
    /** The room is known and its subscription has been asked for. */
    | "known"
    /** The server answered without the room: the user cannot see it, or it does not exist. */
    | "absent"
    /** The server has not answered in time. The room may still arrive. */
    | "timeout"
    /** The client or connection was replaced while waiting. */
    | "replaced";

// the complete set of lists made in SSS. The manager will spider all of these lists depending
// on the count for each one, except for the recent list which stays at its first page.
// None asks for include_old_rooms: simplified sliding sync (MSC4186) has no such option and Synapse ignores it. An
// older version of an upgraded room the user is still in comes through the lists like any other room.
const sssLists: Record<string, MSC3575List> = {
    recent: {
        ranges: [[0, RECENT_ROOMS - 1]],
        timeline_limit: RECENT_TIMELINE_LIMIT,
        required_state: CATALOG_STATE,
        filters: {
            is_invite: false,
            not_room_types: ["m.space"],
        },
    },
    // Voice channels, asked for by themselves from the first request on: homeservers order rooms by their latest message,
    // and a voice channel seldom has one, so the other lists reach them last while people wait to see who is in a call.
    calls: {
        ranges: [[0, 49]],
        timeline_limit: CALLS_TIMELINE_LIMIT,
        required_state: CATALOG_STATE,
        filters: {
            is_invite: false,
            room_types: [RoomType.UnstableCall, RoomType.ElementVideo],
        },
    },
    spaces: {
        ranges: [[0, 10]],
        timeline_limit: 0, // we don't care about the most recent message for spaces
        required_state: SPACE_LIST_STATE,
        filters: {
            room_types: ["m.space"],
        },
    },
    invites: {
        ranges: [[0, 10]],
        timeline_limit: 1, // most recent message display
        required_state: CATALOG_STATE,
        filters: {
            is_invite: true,
        },
    },
    favourites: {
        ranges: [[0, 10]],
        timeline_limit: LIST_TIMELINE_LIMIT,
        required_state: CATALOG_STATE,
        filters: {
            tags: ["m.favourite"],
        },
    },
    dms: {
        ranges: [[0, 10]],
        timeline_limit: LIST_TIMELINE_LIMIT,
        required_state: CATALOG_STATE,
        filters: {
            is_dm: true,
            is_invite: false,
            // If a DM has a Favourite & Low Prio tag then it'll be shown in those lists instead
            not_tags: ["m.favourite", "m.lowpriority"],
        },
    },
    untagged: {
        // SSS will dupe suppress invites/dms from here, so we don't need "not dms, not invites"
        ranges: [[0, 10]],
        timeline_limit: LIST_TIMELINE_LIMIT,
        required_state: CATALOG_STATE,
    },
};

/**
 * A session's saved rows adopted for a resumable start: the cache, the snapshot to show and, if the rows matched,
 * the checkpoint to resume from. Built once, before the manager is set up, and used once.
 */
export interface ResumeAdoption {
    client: MatrixClient;
    cache: SlidingSyncCache;
    context: ResumeContext;
    snapshot: SlidingSyncSnapshot | null;
    /** Absent when nothing matched: the connection starts without a position and earns its first checkpoint. */
    checkpoint?: ResumeCheckpoint;
    /** The owner generation the adoption belongs to. */
    generation: number;
}

/** Lists whose range stays at its first page while the others grow to every room. */
const FIXED_LISTS = new Set(["recent"]);

/** Lists whose whole first page is part of the first request, even of a start that opens a room. */
const FIRST_LISTS = new Set(["calls"]);

/** The most rooms with an ongoing call shown with the first ones saved: each takes time from the first drawing. */
const MAX_CALLS_SHOWN_FIRST = 20;

/** Whether a call membership is of someone who has not left and whose membership has not expired. */
function isInCall(content: IContent | undefined, sentAt: number): boolean {
    // Saved events are not checked when they are read, so one may lack its content.
    const { application, created_ts: createdTs, expires } = content ?? {};
    if (!application) return false;
    return (createdTs ?? sentAt) + (expires ?? DEFAULT_EXPIRE_DURATION) > Date.now();
}

/** The saved rooms with someone in a call as far as this device knows, the most recently active first. */
function roomsInCall(rooms: Record<string, MSC3575RoomData>): string[] {
    return Object.entries(rooms)
        .filter(([, data]) =>
            data.required_state?.some(
                (event) =>
                    event.type === EventType.GroupCallMemberPrefix && isInCall(event.content, event.origin_server_ts),
            ),
        )
        .sort(([, a], [, b]) => (b.bump_stamp ?? 0) - (a.bump_stamp ?? 0))
        .slice(0, MAX_CALLS_SHOWN_FIRST)
        .map(([roomId]) => roomId);
}

export type PartialSlidingSyncRequest = {
    filters?: MSC3575Filter;
    sort?: string[];
    ranges?: [startIndex: number, endIndex: number][];
};

/**
 * This class manages the entirety of sliding sync at a high UI/UX level. It controls the placement
 * of placeholders in lists, controls updating sliding window ranges, and controls which events
 * are pulled down when. The intention behind this manager is be the single place to look for sliding
 * sync options and code.
 *
 * Rooms are subscribed through leases: the room someone is viewing, the rooms of their calls, the Space they are
 * looking at and the rooms they are about to open. Released rooms stay subscribed for a grace period and are then
 * dropped, so the subscriptions of a long session stay bounded.
 */
/** The bytes each subscription definition takes, measured once: a definition is never changed, only replaced. */
const subscriptionSizes = new WeakMap<MSC3575RoomSubscription, number>();

/** The bytes a room's subscription takes in a request, as `"roomId":{...},`. */
function subscriptionBytes(roomId: string, subscription: MSC3575RoomSubscription | undefined): number {
    let size = subscription ? subscriptionSizes.get(subscription) : undefined;
    if (size === undefined) {
        size = JSON.stringify(subscription ?? {}).length;
        if (subscription) subscriptionSizes.set(subscription, size);
    }
    return roomId.length + size + 4;
}

/** How long a read of room state waits for the server, such as one an integration manager or widget asked for. */
export const ROOM_STATE_READ_TIMEOUT_MS = 15_000;

/**
 * The most rooms whose state is being asked for by reads at once. A reader of every room, such as a widget allowed
 * every room, reads them a few at a time instead of making one request carry them all.
 */
export const MAX_STATE_READ_ROOMS = 8;

/**
 * The most selectors added to one room's subscription for the state demanded of it, whatever the number of demands.
 * Every request carries every subscription.
 */
export const MAX_DEMANDED_SELECTORS_PER_ROOM = 32;

/**
 * The state two `required_state` lists both bring, each entry once: a wildcard on one side brings every entry the other
 * names, and either side may be the wider.
 */
function requiredStateOfBoth(
    a: readonly (readonly string[])[],
    b: readonly (readonly string[])[],
): (readonly string[])[] {
    const both = new Map<string, readonly string[]>();
    for (const entry of a) if (requiredStateIncludes(b, entry)) both.set(JSON.stringify(entry), entry);
    for (const entry of b) if (requiredStateIncludes(a, entry)) both.set(JSON.stringify(entry), entry);
    return [...both.values()];
}

/** The bytes the account lists take in a request. */
function listBytes(slidingSync: SlidingSync): number {
    let size = 0;
    for (const listName in sssLists) {
        const params = slidingSync.getListParams(listName);
        if (params) size += listName.length + JSON.stringify(params).length + 4;
    }
    return size;
}

function supportKey(client: MatrixClient): string {
    return `mx_sliding_sync_offered:${client.baseUrl}`;
}

/** Where this device notes, per homeserver, until when sliding sync is left alone because, though offered, it failed. */
function unusableKey(client: MatrixClient): string {
    return `mx_sliding_sync_unusable:${client.baseUrl}`;
}

/** How long sliding sync that was offered but failed is left alone before it is tried again. */
export const UNUSABLE_RETRY_MS = 24 * 60 * 60 * 1000;

/** How many requests in a row may fail as sliding sync that does not work, such as rejected ones, before it is let go. */
const FAILURES_BEFORE_UNUSABLE = 3;

export class SlidingSyncManager {
    public static serverSupportsSlidingSync: boolean;

    public static readonly ListSpaces = "space_list";
    public static readonly ListSearch = "search_list";
    private static readonly internalInstance = new SlidingSyncManager();

    public slidingSync?: SlidingSync;
    private client?: MatrixClient;
    private readonly bootstrapRooms = new Set<string>();
    private readonly roomWaiters = new Set<() => void>();
    private readonly initialTimelines = new Map<
        string,
        {
            promise: Promise<boolean>;
            resolve: (expanded: boolean) => void;
            phase: "initial" | "expanding";
            received: boolean;
            needsExpansion: boolean;
            timeout?: ReturnType<typeof setTimeout>;
        }
    >();
    private cancelInitialPreparations?: () => void;

    private leases = new RoomSubscriptionLeases(() => {});
    private viewLease?: RoomSubscriptionLease;
    private spaceLease?: RoomSubscriptionLease;
    private readonly callLeases = new Map<string, RoomSubscriptionLease>();
    // Rooms someone looks at outside the room view, such as in their settings, with how many holds each has. They
    // outlive a connection: a new one subscribes them again.
    private readonly roomHolds = new Map<string, { count: number; lease?: RoomSubscriptionLease }>();
    // Rooms the crypto layer says are encrypted, even before their encryption state has arrived.
    private readonly encryptedRooms = new Set<string>();
    // Rooms we were told are Spaces before we have seen them.
    private readonly expectedSpaces = new Set<string>();
    // The subscription each subscribed room was last given: a named one, or one derived for demanded state.
    private readonly appliedNames = new Map<string, string>();
    // State that readers outside the room view ask for, such as integration managers and widgets. Demands outlive a
    // connection: a new one asks for their state again.
    private readonly stateDemands = new RoomStateDemands(() => this.scheduleFlush(true));
    // The state each list and named subscription asks for on the current connection, with that of labs features on.
    private profiles: RoomStateProfiles = roomStateProfiles(NO_LABS);
    // Subscriptions derived from a room's profile by adding its demanded state, one per room, by name, with its
    // content as JSON so a change is noticed. They go when no subscribed room uses them, so they never outgrow the
    // demanded rooms. The connection holds the definition each name was last given.
    private readonly derivedSubscriptions = new Map<string, { subscription: MSC3575RoomSubscription; json: string }>();
    private readonly registeredDerived = new Map<string, MSC3575RoomSubscription>();
    // Rooms whose demanded state the current subscriptions add, as given room by the last apply.
    private admittedDemands = new Set<string>();
    // The state each subscribed room's last applied answer brought, from the request it answered.
    private readonly appliedCoverage = new Map<string, readonly (readonly string[])[]>();
    // Rooms with reads waiting for their state, with how many each, and reads waiting for a room to be free. A new
    // connection starts afresh, and wakes reads waiting for the old one so they give up.
    private readingRooms = new Map<string, number>();
    private readQueue: Array<() => void> = [];
    private flushQueued = false;
    private flushTimer?: ReturnType<typeof setTimeout>;
    // Whether subscriptions changed while the server was working out an answer; see flush.
    private flushHeld = false;
    // The Space whose channels are subscribed, the rooms met walking its tree, and the Space asked for before the
    // connection existed.
    private activeSpaceId?: string;
    private spaceTree = new Set<string>();
    private spaceChannels = new Set<string>();
    private spaceTreeChanged = false;
    // Whether every list has grown to cover the whole account, so known rooms are kept up to date by the lists.
    private listsCoverAccount = false;
    // Rooms the server answered a subscription without, until they arrive after all.
    private readonly absentRooms = new Set<string>();
    // Channels nobody has seen, asked about until a response to a request that carried them is applied.
    private readonly discoveries = new Set<string>();
    // Channels the server did not send when asked about, such as rooms the user has never been in, which sliding
    // sync does not serve. They are not asked about again until there is news of them, such as someone opening one.
    private readonly unsuppliedRooms = new Set<string>();
    // Saved channels already asked to be applied in the background, so each is asked for once.
    private readonly savedChannelsAsked = new Set<string>();
    // Rooms the server has sent data for on this connection, and saved rooms it turned out the user had left while
    // this device was away.
    private readonly liveRooms = new Set<string>();
    // Rooms the response being applied has data for, published once it has been applied.
    private readonly arrivingLiveRooms = new Set<string>();
    private readonly leftWhileAway = new Set<string>();
    // The rooms of the validated base a resumed connection continues from, fixed before the SDK takes any of them.
    // An answer without one of them says nothing about it: the server sends only what changed.
    private savedBase: ReadonlySet<string> = new Set();
    // Told when it changes whether a room may still arrive or has, such as for a channel opened before it arrived.
    private readonly arrivalListeners = new Set<() => void>();
    // What is held while sync applies a batch of rooms, such as the Space store working out every Space's rooms once
    // for all the rooms a response brings, and what releases the holds of the response being applied.
    private readonly roomBatchHolds = new Set<() => () => void>();
    private releaseResponseHolds?: () => void;
    // Whether the server has answered a request on the current connection; how many requests in a row failed as
    // sliding sync that does not work, since it last answered; and how many in a row it said it did not know.
    private answeredConnection = false;
    private failures = 0;
    private forgotten = 0;
    private readonly unusableListeners = new Set<() => void>();
    // When the sync response being applied arrived, and the pending read of changes made outside one.
    private applyingSince?: number;
    private spaceTreeTimer?: ReturnType<typeof setTimeout>;
    // Each walked Space's children in the Space's order, with the child events they were sorted from.
    private readonly sortedChildren = new Map<string, { events: MatrixEvent[]; sorted: MatrixEvent[] }>();
    private pendingActiveSpace?: string;
    // The rooms the app opens at start, restored from this device before the others.
    private roomsShownFirst: string[] = [];

    private configureDefer = Promise.withResolvers<void>();

    // What this device keeps of the session's rooms, shown at the next start before the server answers.
    private cache?: SlidingSyncCache;
    // A cache whose saved rooms are already being read, before the client is set up.
    private prefetched?: {
        client: MatrixClient;
        cache: SlidingSyncCache;
    };
    // The saved rows adopted for a resumable start, used by the next setup.
    private adoption?: ResumeAdoption;
    private detachCache?: () => void;
    // The resumable connection's starting point, once its cache is attached.
    private resumeStart?: {
        client: MatrixClient;
        slidingSync: SlidingSync;
        resume: SlidingSyncResume;
        historyRepair: HistoryAnchorRepair;
    };
    // The cache being let go, whose last write a shutdown waits for.
    private cacheDisposal?: Promise<void>;
    private countEngine?: NotificationCountEngine;

    public static get instance(): SlidingSyncManager {
        return SlidingSyncManager.internalInstance;
    }

    private configure(
        client: MatrixClient,
        proxyUrl: string,
        initialRoomId?: string,
        savedLists?: AnsweredLists,
    ): SlidingSync {
        this.detachCache?.();
        this.detachCache = undefined;
        this.cancelInitialPreparations?.();
        this.initialTimelines.clear();
        for (const settle of this.roomWaiters) settle();
        this.client?.off(RoomStateEvent.Events, this.onSpaceState);
        this.client?.off(ClientEvent.Room, this.onRoomStored);
        this.client?.off(RoomEvent.MyMembership, this.onMyMembership);
        this.client?.off(RoomEvent.Redaction, this.onSpaceRedaction);
        this.client?.off(RoomEvent.RedactionCancelled, this.onSpaceRedaction);
        this.client = client;
        client.on(RoomStateEvent.Events, this.onSpaceState);
        client.on(ClientEvent.Room, this.onRoomStored);
        client.on(RoomEvent.MyMembership, this.onMyMembership);
        client.on(RoomEvent.Redaction, this.onSpaceRedaction);
        client.on(RoomEvent.RedactionCancelled, this.onSpaceRedaction);
        this.bootstrapRooms.clear();
        this.encryptedRooms.clear();
        this.expectedSpaces.clear();
        this.appliedNames.clear();
        this.registeredDerived.clear();
        this.derivedSubscriptions.clear();
        this.admittedDemands = new Set();
        this.appliedCoverage.clear();
        this.stateDemands.cancelReads();
        this.stateDemands.reset();
        this.readingRooms = new Map();
        for (const wake of this.readQueue.splice(0)) wake();
        this.leases.dispose();
        this.leases = new RoomSubscriptionLeases(this.scheduleFlush);
        this.viewLease = undefined;
        this.spaceLease = undefined;
        this.callLeases.clear();
        this.activeSpaceId = undefined;
        this.listsCoverAccount = false;
        this.absentRooms.clear();
        this.discoveries.clear();
        this.unsuppliedRooms.clear();
        this.savedChannelsAsked.clear();
        this.liveRooms.clear();
        this.arrivingLiveRooms.clear();
        this.answeredConnection = false;
        this.failures = 0;
        this.forgotten = 0;
        this.leftWhileAway.clear();
        this.savedBase = new Set();
        this.spaceTree = new Set();
        this.spaceChannels = new Set();
        this.stopFollowingSpaceTree();
        if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
        this.flushTimer = undefined;
        this.flushQueued = false;
        this.flushHeld = false;
        // The client applies retention only if the setting was on when it was created, as it is now.
        this.profiles = roomStateProfiles({ retention: SettingsStore.getValue("feature_retention") });
        // create the set of lists we will use.
        const lists = new Map();
        for (const listName in sssLists) {
            if (savedLists) {
                // A resumed connection asks again for the ranges its checkpoint was answered with, even for a deep
                // link: the server sends only what changed in them. The fixed list keeps its one range.
                const saved = savedLists[listName]?.ranges[0];
                const definition = this.listDefinition(listName);
                lists.set(listName, {
                    ...definition,
                    ranges: FIXED_LISTS.has(listName) || !saved ? definition.ranges : [[0, saved[1]]],
                });
                continue;
            }
            if (FIRST_LISTS.has(listName)) {
                lists.set(listName, this.listDefinition(listName));
                continue;
            }
            // A resolved destination takes priority over background room discovery on the first response.
            if (initialRoomId?.startsWith("!")) continue;
            lists.set(listName, {
                ...this.listDefinition(listName),
                ranges: [[0, 0]],
                timeline_limit: listName === "spaces" ? 0 : 1,
            });
        }
        // by default use the encrypted subscription as that gets everything, which is a safer
        // default than potentially missing member events.
        this.slidingSync = new SlidingSync(proxyUrl, lists, ENCRYPTED_SUBSCRIPTION, client, SLIDING_SYNC_TIMEOUT_MS);
        for (const [name, subscription] of this.profiles.named) {
            this.slidingSync.addCustomSubscription(name, subscription);
        }
        this.trackInitialTimelines(this.slidingSync);
        // Responses are followed from the start, so a change is never read while one is half applied.
        this.slidingSync.on(SlidingSyncEvent.Lifecycle, this.onResponseApplied);
        this.slidingSync.on(SlidingSyncEvent.RoomData, this.onLiveRoomData);
        this.slidingSync.on(SlidingSyncEvent.Applied, this.onStateApplied);
        // After what follows each response here, so what was held sees all of it.
        this.slidingSync.on(SlidingSyncEvent.Applied, this.endResponseHolds);
        // The server's counts are not real (Synapse sends zero), so they are worked out here.
        this.countEngine?.stop();
        const countEngine = new NotificationCountEngine(client, this.slidingSync);
        this.countEngine = countEngine;
        countEngine.start();
        const ownedSync = this.slidingSync;
        // SlidingSync has no stopped event. Settle waits before our owned instance stops.
        const stop = ownedSync.stop.bind(ownedSync);
        ownedSync.stop = (): void => {
            if (this.slidingSync === ownedSync) {
                this.cancelInitialPreparations?.();
                for (const settle of this.roomWaiters) settle();
                this.stopFollowingSpaceTree();
            }
            ownedSync.off(SlidingSyncEvent.Lifecycle, this.onResponseApplied);
            ownedSync.off(SlidingSyncEvent.RoomData, this.onLiveRoomData);
            ownedSync.off(SlidingSyncEvent.Applied, this.onStateApplied);
            ownedSync.off(SlidingSyncEvent.Applied, this.endResponseHolds);
            // A response cut short by stopping is never applied in full.
            this.endResponseHolds();
            countEngine.stop();
            stop();
        };
        this.configureDefer.resolve();
        return this.slidingSync;
    }

    /**
     * Preparation of this client's first room timeline. True means native expansion was processed.
     * A view mounted after completion can load the expanded cached timeline immediately.
     */
    public initialTimelinePreparation(client: MatrixClient, roomId: string): Promise<boolean> | undefined {
        return this.client === client ? this.initialTimelines.get(roomId)?.promise : undefined;
    }

    private beginInitialTimeline(roomId: string): void {
        this.bootstrapRooms.add(roomId);
        if (this.initialTimelines.has(roomId)) return;
        const { promise, resolve } = Promise.withResolvers<boolean>();
        this.initialTimelines.set(roomId, {
            promise,
            resolve,
            phase: "initial",
            received: false,
            needsExpansion: false,
        });
        if (!this.cancelInitialPreparations && this.slidingSync) this.trackInitialTimelines(this.slidingSync);
    }

    private settleInitialTimeline(roomId: string, expanded: boolean): void {
        const preparation = this.initialTimelines.get(roomId);
        if (!preparation) return;
        clearTimeout(preparation.timeout);
        this.initialTimelines.delete(roomId);
        if (preparation.phase === "expanding" && this.slidingSync) {
            const room = this.client?.getRoom(roomId);
            if (room) this.upgradeDiscoveredRoom(room);
            else this.scheduleFlush(true);
        }
        preparation.resolve(expanded);
        if (this.initialTimelines.size === 0) this.cancelInitialPreparations?.();
    }

    /** Expand only a public notice-only tail, after its first response has reached SDK rooms. */
    private trackInitialTimelines(slidingSync: SlidingSync): void {
        const onRoomData = (roomId: string, data: MSC3575RoomData): void => {
            const preparation = this.initialTimelines.get(roomId);
            if (!preparation) return;
            preparation.received = true;
            preparation.needsExpansion =
                (data.timeline?.length ?? 0) > 0 &&
                !(data.required_state ?? []).some(
                    (event) =>
                        event.type === EventType.RoomEncryption ||
                        (event.type === EventType.RoomCreate && event.content?.type === "m.space") ||
                        (event.type === EventType.RoomMember &&
                            event.state_key === this.client?.getUserId() &&
                            ["leave", "ban"].includes(event.content?.membership ?? "")),
                ) &&
                !(data.timeline ?? []).some(
                    (event) =>
                        event.unsigned?.redacted_because === undefined &&
                        !("state_key" in event) &&
                        event.type !== EventType.RoomMember &&
                        event.type !== EventType.RoomRedaction &&
                        event.content?.["m.relates_to"]?.rel_type !== "m.replace" &&
                        event.type !== EventType.Reaction,
                );
        };
        const onComplete = (
            state: SlidingSyncState,
            response: MSC3575SlidingSyncResponse | null,
            error?: Error,
        ): void => {
            if (error) {
                for (const roomId of this.initialTimelines.keys()) this.settleInitialTimeline(roomId, false);
                return;
            }
            if (state !== SlidingSyncState.Complete) return;
            if (this.initialTimelines.size === 0) {
                cancel();
                return;
            }
            if (!response) return;
            for (const [roomId, preparation] of this.initialTimelines) {
                if (
                    preparation.phase === "initial" &&
                    preparation.received &&
                    preparation.needsExpansion &&
                    !this.client?.getRoom(roomId)?.hasEncryptionStateEvent()
                ) {
                    preparation.phase = "expanding";
                    preparation.received = false;
                    // The longer look back must reach the very next request, ahead of background lists.
                    this.applySubscriptions(slidingSync);
                    // Native expansion must not indefinitely suppress ordinary history pagination.
                    preparation.timeout = setTimeout(() => this.settleInitialTimeline(roomId, false), 3000);
                    continue;
                }
                if (
                    preparation.phase === "expanding" &&
                    !preparation.received &&
                    slidingSync.getRoomSubscriptions().has(roomId)
                )
                    continue;
                const expanded = preparation.phase === "expanding" && preparation.received;
                this.settleInitialTimeline(roomId, expanded);
                if (!response.rooms[roomId] && !this.isSavedBase(roomId)) this.bootstrapRooms.delete(roomId);
            }
            if (this.initialTimelines.size === 0) cancel();
        };
        slidingSync.on(SlidingSyncEvent.RoomData, onRoomData);
        slidingSync.on(SlidingSyncEvent.Lifecycle, onComplete);
        let active = true;
        const cancel = (): void => {
            if (!active) return;
            active = false;
            slidingSync.off(SlidingSyncEvent.RoomData, onRoomData);
            slidingSync.off(SlidingSyncEvent.Lifecycle, onComplete);
            for (const preparation of this.initialTimelines.values()) {
                clearTimeout(preparation.timeout);
                preparation.resolve(false);
            }
            this.initialTimelines.clear();
            if (this.cancelInitialPreparations === cancel) this.cancelInitialPreparations = undefined;
        };
        this.cancelInitialPreparations = cancel;
    }

    /**
     * Send subscription changes. Changes someone is waiting for go out with the next request; the rest are batched.
     * @param urgent - True when someone has just opened a room or joined a call.
     */
    private scheduleFlush = (urgent: boolean): void => {
        if (!this.slidingSync) return;
        if (urgent) {
            if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
            this.flushTimer = undefined;
            if (this.flushQueued) return;
            this.flushQueued = true;
            queueMicrotask(() => {
                this.flushQueued = false;
                this.flush();
            });
            return;
        }
        if (this.flushQueued || this.flushTimer !== undefined) return;
        this.flushTimer = setTimeout(() => {
            this.flushTimer = undefined;
            this.flush();
        }, SUBSCRIPTION_BATCH_MS);
    };

    /**
     * Apply subscription changes, but not while the server is working out an answer. A change cancels the request, so
     * changes that follow each other, as at the start, would keep putting its answer off. They go with the next request
     * instead, unless someone waits for a room that has no subscription yet. The first request brings the whole start,
     * so only an opened room with nothing to show is worth sending that again.
     */
    private flush(): void {
        const slidingSync = this.slidingSync;
        if (!slidingSync) return;
        const subscribed = slidingSync.aetherAnswerDue ? slidingSync.getRoomSubscriptions() : undefined;
        const waitedFor = [this.viewLease?.roomId, ...this.callLeases.keys()].some(
            (roomId) =>
                roomId && !subscribed?.has(roomId) && (this.answeredConnection || !this.client?.getRoom(roomId)),
        );
        this.flushHeld = !!subscribed && !waitedFor;
        if (!this.flushHeld) this.applySubscriptions(slidingSync);
    }

    /** Apply the changes held while the server worked out an answer, now that it came or failed. */
    private releaseHeldFlush(): void {
        if (!this.flushHeld) return;
        this.flushHeld = false;
        if (this.slidingSync) this.applySubscriptions(this.slidingSync);
    }

    /**
     * The subscription a room should have: its profile, from what it is and why it is subscribed, with any demanded
     * state the profile does not bring added.
     */
    private subscriptionNameFor(roomId: string): string {
        const base = this.profileNameFor(roomId);
        if (!this.admittedDemands.has(roomId)) return base;
        const missing = this.demandedAdditions(roomId, base);
        if (missing.size === 0) return base;
        const profile = this.profiles.named.get(base)!;
        const keys = [...missing.keys()].sort();
        const subscription = {
            ...profile,
            required_state: [...(profile.required_state ?? []), ...keys.map((key) => missing.get(key)!)],
        };
        // One name per room, kept while the room's profile stays the same; its definition follows the demanded state.
        const name = `${base}+${roomId}`;
        const json = JSON.stringify(subscription);
        if (this.derivedSubscriptions.get(name)?.json !== json)
            this.derivedSubscriptions.set(name, { subscription, json });
        return name;
    }

    /** The `required_state` entries the state demanded of a room adds to a profile, by their JSON. */
    private demandedAdditions(roomId: string, base: RoomSubscriptionName): Map<string, [string, string]> {
        const profile = this.profiles.named.get(base)!;
        const missing = new Map<string, [string, string]>();
        for (const selector of this.stateDemands.selectorsFor(roomId)) {
            if (requiredStateCovers(profile.required_state ?? [], selector)) continue;
            const entry = requiredStateFor(selector);
            missing.set(JSON.stringify(entry), entry);
        }
        return missing;
    }

    /** The state a room's subscription asks for now, or none for a room not subscribed. */
    private currentRequiredState(roomId: string): readonly (readonly string[])[] {
        const name = this.appliedNames.get(roomId);
        return (name && this.subscriptionNamed(name)?.required_state) || [];
    }

    /** A list as first asked for, with the state the current connection's profiles ask for. */
    private listDefinition(listName: string): MSC3575List {
        const requiredState = listName === "spaces" ? this.profiles.spaceList : this.profiles.catalog;
        return { ...sssLists[listName], required_state: requiredState };
    }

    /** A subscription by name: a named profile, or one derived for demanded state. */
    private subscriptionNamed(name: string): MSC3575RoomSubscription | undefined {
        return (
            this.profiles.named.get(name as RoomSubscriptionName) ?? this.derivedSubscriptions.get(name)?.subscription
        );
    }

    /** The profile a room should be subscribed with, from what it is and why it is subscribed. */
    private profileNameFor(roomId: string): RoomSubscriptionName {
        if (this.initialTimelines.get(roomId)?.phase === "expanding") return RoomSubscriptionName.ExpandedBootstrap;
        const room = this.client?.getRoom(roomId);
        if (this.expectedSpaces.has(roomId) || room?.isSpaceRoom()) return RoomSubscriptionName.Space;
        if (this.spaceChannels.has(roomId) && !this.bootstrapRooms.has(roomId) && !this.leases.has(roomId)) {
            // Only subscribed because its Space is open: what a list entry gets, whatever it was given before. Every
            // request carries it again, so a larger one would cost bytes on every request.
            return RoomSubscriptionName.Channel;
        }
        if (!room || this.bootstrapRooms.has(roomId)) return RoomSubscriptionName.Bootstrap;
        if (!this.leases.has(roomId) && this.stateDemands.has(roomId)) {
            // Only its state is read: what a list entry gets, with that state. An encrypted room needs every member
            // only to send to it.
            return RoomSubscriptionName.State;
        }
        if (room.hasEncryptionStateEvent() || this.encryptedRooms.has(roomId)) return RoomSubscriptionName.Encrypted;
        const purposes = this.leases.purposes(roomId);
        if (purposes.has("view") || purposes.has("call") || purposes.has("space")) return RoomSubscriptionName.Room;
        // A room that is only likely to be opened, or kept for its grace period, never loses history it was given:
        // a smaller subscription would be sent again for nothing.
        // A subscription derived for demanded state is named after its profile.
        const applied = this.appliedNames.get(roomId)?.split("+")[0];
        if (
            applied &&
            applied !== RoomSubscriptionName.Prefetch &&
            applied !== RoomSubscriptionName.Space &&
            applied !== RoomSubscriptionName.Channel &&
            applied !== RoomSubscriptionName.State
        ) {
            return RoomSubscriptionName.Room;
        }
        return RoomSubscriptionName.Prefetch;
    }

    /** Bring the connection's room subscriptions in line with the leases, sending a request only if they changed. */
    private applySubscriptions(slidingSync: SlidingSync): void {
        if (this.slidingSync !== slidingSync) return;
        const desired = new Set(this.leases.roomIds());
        for (const roomId of this.bootstrapRooms) desired.add(roomId);
        for (const roomId of this.initialTimelines.keys()) desired.add(roomId);
        if (desired.size > MAX_ROOM_SUBSCRIPTIONS) {
            logger.warn(`SlidingSync: ${desired.size} rooms need a subscription, more than the protocol allows`);
        }
        // Rooms subscribed anyway are measured with their profile alone: what demands add is given room below.
        this.admittedDemands = new Set();
        // Every request carries every subscription, so the request is measured as it will be sent.
        let bytes = listBytes(slidingSync);
        const bytesFor = (roomId: string): number => {
            const name = this.subscriptionNameFor(roomId);
            return subscriptionBytes(roomId, this.subscriptionNamed(name));
        };
        for (const roomId of desired) bytes += bytesFor(roomId);
        // The state demanded of rooms comes next, live demands such as ban lists first, while the request stays within
        // its limits: what it adds to a room that is subscribed anyway counts as much as a room subscribed for it.
        // Rooms subscribed anyway were measured above with their profile alone. A read that has no room fails rather
        // than waiting; a live demand waits for room.
        for (const roomId of this.stateDemands.roomIdsByPriority()) {
            const subscribed = desired.has(roomId);
            const before = subscribed ? bytesFor(roomId) : 0;
            const additions = this.demandedAdditions(roomId, this.profileNameFor(roomId)).size;
            this.admittedDemands.add(roomId);
            const after = bytesFor(roomId);
            const fits =
                additions <= MAX_DEMANDED_SELECTORS_PER_ROOM &&
                (subscribed || desired.size < MAX_ROOM_SUBSCRIPTIONS) &&
                bytes - before + after <= REQUEST_BUDGET_BYTES;
            if (!fits) {
                this.admittedDemands.delete(roomId);
                // What the room's demanded state brought stops being kept current; what its profile asks for is
                // kept, as the subscriptions are compared with what answers brought below.
                this.stateDemands.overCapacity(roomId);
                continue;
            }
            desired.add(roomId);
            bytes += after - before;
        }
        // The open Space's channels are sent as long as the request stays small, in the Space's order.
        for (const roomId of this.spaceChannels) {
            if (desired.has(roomId)) continue;
            const size = bytesFor(roomId);
            if (desired.size >= MAX_ROOM_SUBSCRIPTIONS || bytes + size > REQUEST_BUDGET_BYTES) break;
            desired.add(roomId);
            bytes += size;
        }
        let changed = false;
        for (const roomId of desired) {
            const name = this.subscriptionNameFor(roomId);
            const derived = this.derivedSubscriptions.get(name)?.subscription;
            if (derived && this.registeredDerived.get(name) !== derived) {
                // A replaced definition is sent again for every room using it.
                slidingSync.addCustomSubscription(name, derived);
                this.registeredDerived.set(name, derived);
                changed = true;
            }
            if (this.appliedNames.get(roomId) === name) continue;
            this.appliedNames.set(roomId, name);
            slidingSync.useCustomSubscription(roomId, name);
            changed = true;
        }
        for (const roomId of this.appliedNames.keys()) {
            if (desired.has(roomId)) continue;
            this.appliedNames.delete(roomId);
            // An unsubscribed room's state is no longer kept current.
            this.appliedCoverage.delete(roomId);
        }
        // Nor is state a room's subscription no longer asks for, such as demanded state let go once it stopped
        // lingering, or a derived definition that narrowed under the same name.
        for (const [roomId, coverage] of this.appliedCoverage) {
            this.appliedCoverage.set(roomId, requiredStateOfBoth(coverage, this.currentRequiredState(roomId)));
        }
        const current = slidingSync.getRoomSubscriptions();
        const sameRooms = current.size === desired.size && [...desired].every((roomId) => current.has(roomId));
        if (changed || !sameRooms) slidingSync.modifyRoomSubscriptions(desired);
        this.dropUnusedDerivedSubscriptions(slidingSync);
    }

    /** Forget subscriptions derived for rooms that no longer use them, here and on the connection. */
    private dropUnusedDerivedSubscriptions(slidingSync: SlidingSync): void {
        const used = new Set(this.appliedNames.values());
        for (const name of this.derivedSubscriptions.keys()) {
            if (used.has(name)) continue;
            if (this.registeredDerived.has(name) && !slidingSync.removeCustomSubscription(name)) continue;
            this.derivedSubscriptions.delete(name);
            this.registeredDerived.delete(name);
        }
    }

    /**
     * Ensure that this list is registered.
     * @param listKey The list key to register
     * @param updateArgs The fields to update on the list.
     * @returns The complete list request params
     */
    public async ensureListRegistered(listKey: string, updateArgs: PartialSlidingSyncRequest): Promise<MSC3575List> {
        logger.debug("ensureListRegistered:::", listKey, updateArgs);
        await this.configureDefer.promise;
        let list = this.slidingSync!.getListParams(listKey);
        if (!list) {
            list = {
                ranges: [[0, 20]],
                sort: ["by_notification_level", "by_recency"],
                timeline_limit: LIST_TIMELINE_LIMIT,
                required_state: [
                    [EventType.RoomJoinRules, ""], // the public icon on the room list
                    [EventType.RoomAvatar, ""], // any room avatar
                    [EventType.RoomTombstone, ""], // lets JS SDK hide rooms which are dead
                    [EventType.RoomEncryption, ""], // lets rooms be configured for E2EE correctly
                    [EventType.RoomCreate, ""], // for isSpaceRoom checks
                    [EventType.RoomMember, MSC3575_STATE_KEY_ME], // lets the client calculate that we are in fact in the room
                    [EventType.RoomMember, MSC3575_STATE_KEY_LAZY], // senders in the cached timeline
                ],
                ...updateArgs,
            };
        } else {
            const updatedList = { ...list, ...updateArgs };
            // cannot use objectHasDiff as we need to do deep diff checking
            if (JSON.stringify(list) === JSON.stringify(updatedList)) {
                logger.debug("list matches, not sending, update => ", updateArgs);
                return list;
            }
            list = updatedList;
        }

        try {
            // if we only have range changes then call a different function so we don't nuke the list from before
            if (updateArgs.ranges && Object.keys(updateArgs).length === 1) {
                this.slidingSync!.setListRanges(listKey, updateArgs.ranges);
            } else {
                this.slidingSync!.setList(listKey, list);
            }
        } catch (err) {
            logger.debug("ensureListRegistered: update failed txn_id=", err);
        }
        return this.slidingSync!.getListParams(listKey)!;
    }

    /**
     * Announces that the user has chosen to view the given room and that room will now
     * be displayed, so it should have more state loaded. The previously viewed room is released, and stays
     * subscribed for a grace period.
     * @param roomId The room to set visible
     * @returns How the room was found. Waits for a room nobody has seen yet, until the server sends it, answers
     * without it, or takes too long.
     */
    public async setRoomVisible(roomId: string): Promise<RoomVisibility> {
        await this.configureDefer.promise;
        // Opening a channel the server did not send before is news of it: as one of its Space's, it is asked about
        // again.
        if (this.unsuppliedRooms.delete(roomId)) this.markSpaceTreeChanged(roomId);
        const client = this.client!;
        const slidingSync = this.slidingSync!;
        if (this.viewLease?.roomId !== roomId) {
            const previous = this.viewLease;
            this.viewLease = this.leases.acquire(roomId, "view");
            previous?.release();
        }

        let room = client.getRoom(roomId);
        if (!room && slidingSync.hasSavedRoom(roomId)) {
            // This device's saved data for the room still waits its turn, such as a Space's channel restored in
            // the background. Applying it now shows the room without waiting for the server.
            await slidingSync.restoreSavedRooms([roomId]);
            if (this.client !== client || this.slidingSync !== slidingSync) return "replaced";
            room = client.getRoom(roomId);
        }
        if (room) {
            // The crypto layer remembers encryption even if the room's state is incomplete or was removed.
            if (!room.hasEncryptionStateEvent() && (await client.getCrypto()?.isEncryptionEnabledInRoom(roomId))) {
                this.encryptedRooms.add(roomId);
                this.scheduleFlush(true);
            }
            if (this.client !== client || this.slidingSync !== slidingSync) return "replaced";
            logger.log("SlidingSync setRoomVisible:", roomId);
            return "known"; // we have data already for this room, show immediately e.g it's in a list
        }

        // Unknown rooms first fetch encryption metadata and lazy members, then upgrade once discovered.
        logger.log("SlidingSync setRoomVisible: waiting for", roomId);
        this.beginInitialTimeline(roomId);
        this.scheduleFlush(true);
        return this.waitForRoom(client, slidingSync, roomId);
    }

    /**
     * Wait until a room is known, the server answers a request carrying its subscription without it, or the wait
     * times out.
     */
    private waitForRoom(client: MatrixClient, slidingSync: SlidingSync, roomId: string): Promise<RoomVisibility> {
        return new Promise((resolve) => {
            const settle = (outcome: RoomVisibility): void => {
                client.off(ClientEvent.Room, onRoom);
                slidingSync.off(SlidingSyncEvent.Lifecycle, onLifecycle);
                clearTimeout(timer);
                this.roomWaiters.delete(onReplaced);
                resolve(outcome);
            };
            const onReplaced = (): void => settle("replaced");
            const onRoom = (r: Room): void => {
                if (this.client !== client || this.slidingSync !== slidingSync) {
                    settle("replaced");
                    return;
                }
                if (r.roomId !== roomId) return;
                this.upgradeDiscoveredRoom(r);
                settle("known");
            };
            const onLifecycle = (
                state: SlidingSyncState,
                response: MSC3575SlidingSyncResponse | null,
                error?: Error,
            ): void => {
                if (state !== SlidingSyncState.Complete || !response || error) return;
                if (client.getRoom(roomId)) {
                    settle("known");
                    return;
                }
                // Only an answer to a request that asked about the room says anything about it.
                if (!slidingSync.getRequestForResponse(response)?.roomSubscriptions.has(roomId)) return;
                // A saved room the server did not send is unchanged: it is shown once its saved data is applied.
                if (response.rooms?.[roomId] || this.isSavedBase(roomId)) return;
                // The server has answered this subscription without the room. Stop asking for its history.
                logger.log("SlidingSync setRoomVisible: the server did not send", roomId);
                this.absentRooms.add(roomId);
                this.notifyArrivals();
                this.bootstrapRooms.delete(roomId);
                this.settleInitialTimeline(roomId, false);
                settle("absent");
            };
            this.roomWaiters.add(onReplaced);
            client.on(ClientEvent.Room, onRoom);
            slidingSync.on(SlidingSyncEvent.Lifecycle, onLifecycle);
            const timer = setTimeout(() => {
                logger.warn("SlidingSync setRoomVisible: timed out waiting for", roomId);
                settle("timeout");
            }, ROOM_DISCOVERY_TIMEOUT_MS);
        });
    }

    /**
     * Note that someone is likely to open a room soon, such as by pointing at it in the room list. Its history is
     * fetched in the background, so it opens straight away. Does nothing without sliding sync.
     * @param roomId - The room they may open.
     */
    public prefetchRoom(roomId: string): void {
        if (!this.slidingSync || !roomId.startsWith("!")) return;
        if (this.viewLease?.roomId === roomId) return;
        this.leases.prefetch(roomId);
    }

    /**
     * Keep a room subscribed with the state of an open room while someone looks at it outside the room view, such
     * as in its settings. A room that is only listed has a small part of its state, without its topic or history
     * visibility. Holding it asks for the rest straight away and keeps it current until the hold is released.
     * Works without sliding sync too, where it has no effect until a connection starts.
     * @param roomId - The room.
     * @returns A function that releases the hold. Releasing twice has no further effect.
     */
    public holdRoom(roomId: string): () => void {
        if (!roomId.startsWith("!")) return () => {};
        let hold = this.roomHolds.get(roomId);
        if (!hold) {
            hold = { count: 0 };
            this.roomHolds.set(roomId, hold);
        }
        hold.count++;
        if (this.slidingSync && !hold.lease) hold.lease = this.leases.acquire(roomId, "view");
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const current = this.roomHolds.get(roomId);
            if (!current || --current.count > 0) return;
            this.roomHolds.delete(roomId);
            current.lease?.release();
        };
    }

    /**
     * Ask the server for some of a room's state until the demand is released, such as a widget's state while it
     * runs. Sliding sync sends a room only the state its subscriptions name, so the room is subscribed with it. Under
     * regular sync, or for state already here, the demand is ready at once. A demand made before sliding sync starts
     * is asked for once it does.
     * @param roomId - The room.
     * @param selectors - The state, by concrete event type.
     * @param kind - Whether the state is kept up to date while the demand is held, or only read once. Live demands
     *     are given room in a request first.
     * @returns The demand, to wait on and release.
     * @throws when a selector asks for every event type, which would bring every member of large rooms, or there are
     *     more than one demand may name.
     */
    public demandRoomState(
        roomId: string,
        selectors: readonly RoomStateSelector[],
        kind: RoomStateDemandKind = "live",
    ): RoomStateDemand {
        for (const selector of selectors) requiredStateFor(selector);
        // Every list entry brings the catalog, so it needs no asking once the room's entry has arrived.
        const needed = selectors.filter((selector) => !requiredStateCovers(this.profiles.catalog, selector));
        if (needed.length === 0 && this.liveRooms.has(roomId)) {
            return { roomId, isReady: () => true, whenReady: () => Promise.resolve(), release: () => {} };
        }
        // Held whether or not sliding sync runs yet, so a connection started later asks for it too.
        const demand = this.stateDemands.acquire(roomId, selectors, kind);
        const isReady = (): boolean =>
            !this.slidingSync || demand.isReady() || selectors.every((selector) => this.isStateHere(roomId, selector));
        return {
            roomId,
            isReady,
            whenReady: (timeoutMs) => (isReady() ? Promise.resolve() : demand.whenReady(timeoutMs)),
            release: () => demand.release(),
        };
    }

    /**
     * How many more selectors the state demanded of a room may add to its subscription before that state no longer
     * fits, counting what open demands and state still asked for after release already add. A reader that needs more
     * asks for it a part at a time, as earlier parts are let go.
     * @param roomId - The room.
     */
    public demandedSelectorsLeft(roomId: string): number {
        const used = this.demandedAdditions(roomId, this.profileNameFor(roomId)).size;
        return Math.max(0, MAX_DEMANDED_SELECTORS_PER_ROOM - used);
    }

    /**
     * Read some of a room's current state, asking the server for it first when sliding sync has not sent it. An
     * empty answer means the room has no such state.
     * @param client - The client to read from. Without sliding sync for it, its state is read as it is.
     * @param roomId - The room.
     * @param selector - The state, by concrete event type, with one state key or every key.
     * @param timeoutMs - How long to wait for the server.
     * @returns The matching state events.
     * @throws {RoomStateUnavailableError} when the server did not answer in time, or the connection was replaced.
     */
    public async readRoomState(
        client: MatrixClient,
        roomId: string,
        selector: RoomStateSelector,
        timeoutMs = ROOM_STATE_READ_TIMEOUT_MS,
    ): Promise<MatrixEvent[]> {
        const read = (): MatrixEvent[] => {
            const state = client.getRoom(roomId)?.currentState;
            if (!state) return [];
            if (selector.stateKey === undefined) return state.getStateEvents(selector.type);
            const event = state.getStateEvents(selector.type, selector.stateKey);
            return event ? [event] : [];
        };
        requiredStateFor(selector);
        if (!this.isActiveFor(client)) return read();
        // Every member of a room is loaded lazily, as under regular sync: asking for them all would bring every
        // member of large rooms. One member is asked for like any other state.
        if (selector.type === EventType.RoomMember && selector.stateKey === undefined) return read();
        // A room the server does not serve has no state to read, as under regular sync.
        if (!client.getRoom(roomId) && !this.mayStillArrive(roomId)) return [];
        if (this.isStateHere(roomId, selector)) return read();
        // The read belongs to this connection: one that replaces it while the read waits ends the read.
        const slidingSync = this.slidingSync;
        const stillCurrent = (): boolean => this.isActiveFor(client) && this.slidingSync === slidingSync;
        const leave = await this.enterRead(roomId);
        if (!stillCurrent()) {
            leave();
            throw new RoomStateUnavailableError("released", roomId);
        }
        const demand = this.demandRoomState(roomId, [selector], "read");
        let absent = false;
        try {
            await demand.whenReady(timeoutMs);
        } catch (error) {
            if (!(error instanceof RoomStateUnavailableError && error.reason === "absent")) throw error;
            absent = true;
        } finally {
            demand.release();
            leave();
        }
        if (!stillCurrent()) throw new RoomStateUnavailableError("released", roomId);
        return absent ? [] : read();
    }

    /** Wait for a room to be read from: one already being read, or a free place among {@link MAX_STATE_READ_ROOMS}. */
    private async enterRead(roomId: string): Promise<() => void> {
        // A new connection replaces these and wakes every waiting read.
        const rooms = this.readingRooms;
        const queue = this.readQueue;
        while (rooms === this.readingRooms && !rooms.has(roomId) && rooms.size >= MAX_STATE_READ_ROOMS) {
            await new Promise<void>((resolve) => queue.push(resolve));
        }
        rooms.set(roomId, (rooms.get(roomId) ?? 0) + 1);
        let left = false;
        return () => {
            if (left) return;
            left = true;
            const reads = rooms.get(roomId)! - 1;
            if (reads > 0) {
                rooms.set(roomId, reads);
                return;
            }
            rooms.delete(roomId);
            queue.shift()?.();
        };
    }

    /**
     * Whether a room's state for a selector is here: brought by every list entry, or by the subscription a request
     * carried whose answer has been applied. A confirmed subscription is not enough: its answer is applied after.
     */
    private isStateHere(roomId: string, selector: RoomStateSelector): boolean {
        if (!this.liveRooms.has(roomId)) return false;
        if (requiredStateCovers(this.profiles.catalog, selector)) return true;
        const coverage = this.appliedCoverage.get(roomId);
        return !!coverage && requiredStateCovers(coverage, selector);
    }

    /**
     * Whether sliding sync may still bring a room this client does not know yet, such as a channel its lists have
     * not reached, or one this device saved that is not applied yet.
     * @param roomId - The room.
     * @returns False without sliding sync, for a room the client knows, and for one the server answered without.
     */
    public mayStillArrive(roomId: string): boolean {
        const client = this.client;
        const slidingSync = this.slidingSync;
        if (!client || !slidingSync || client.getRoom(roomId)) return false;
        if (slidingSync.hasSavedRoom(roomId)) return true;
        return !this.listsCoverAccount && !this.absentRooms.has(roomId);
    }

    /**
     * Whether the server has sent data for a room on this connection, rather than the room only being restored from
     * what this device saved.
     * @param roomId - The room.
     */
    public hasLiveData(roomId: string): boolean {
        return this.liveRooms.has(roomId);
    }

    /**
     * Whether a room is in the saved base a resumed connection continues from, and not known to be left: the server
     * leaving it out of an answer means it did not change, not that it is gone.
     */
    private isSavedBase(roomId: string): boolean {
        return this.savedBase.has(roomId) && !this.leftWhileAway.has(roomId);
    }

    /**
     * Whether a room this device saved turned out to be one the user left, or was removed from, while it was away.
     * @param roomId - The room.
     */
    public wasLeftWhileAway(roomId: string): boolean {
        return this.leftWhileAway.has(roomId);
    }

    /**
     * Be told when what {@link mayStillArrive}, {@link hasLiveData} or {@link wasLeftWhileAway} say may have
     * changed.
     * @param listener - Called after each change.
     * @returns A function that stops telling it.
     */
    public onArrivalChange(listener: () => void): () => void {
        this.arrivalListeners.add(listener);
        return () => this.arrivalListeners.delete(listener);
    }

    /**
     * Hold something while sliding sync applies a batch of rooms: each response, and each batch of the rooms this
     * device saved. `hold` is called as a batch starts, and what it returns once the batch is applied, or was cut short
     * or never finishes.
     * @param hold - Starts a hold and returns what ends it.
     * @returns A function to stop holding for later batches.
     */
    public holdWhileApplyingRooms(hold: () => () => void): () => void {
        this.roomBatchHolds.add(hold);
        return () => this.roomBatchHolds.delete(hold);
    }

    /**
     * Start every hold for a batch of saved rooms the SDK applies. Passed to the SDK as `slidingSyncSavedRoomsBatch`.
     * @returns What ends the holds.
     */
    public readonly holdForSavedRooms = (): (() => void) => this.startRoomBatchHolds();

    /**
     * Start every hold, ended by the returned function, or after a while: a batch that never finishes, such as a
     * response whose processing failed, holds nothing for long.
     */
    private startRoomBatchHolds(): () => void {
        if (this.roomBatchHolds.size === 0) return () => {};
        const releases = [...this.roomBatchHolds].map((hold) => hold());
        let ended = false;
        const end = (): void => {
            if (ended) return;
            ended = true;
            clearTimeout(timer);
            for (const release of releases) release();
        };
        const timer = setTimeout(end, RESPONSE_STALL_MS);
        return end;
    }

    /** Whether rooms this device saved still wait to be put in place. */
    private hasSavedRoomsLeft(): boolean {
        for (const roomId of this.savedBase) if (this.slidingSync?.hasSavedRoom(roomId)) return true;
        return false;
    }

    /** Hold what is worked out from every room, ending the holds before, which lets what they kept back run. */
    private beginResponseHolds(): void {
        this.endResponseHolds();
        this.releaseResponseHolds = this.startRoomBatchHolds();
    }

    private readonly endResponseHolds = (): void => {
        const release = this.releaseResponseHolds;
        this.releaseResponseHolds = undefined;
        release?.();
    };

    /**
     * Keep the rooms of ongoing calls subscribed, so their state and chat stay current while someone reads other
     * rooms. Rooms no longer in a call are released.
     * @param roomIds - The rooms with a call this device is connected to.
     */
    public setCallRooms(roomIds: Iterable<string>): void {
        if (!this.slidingSync) return;
        const wanted = new Set(roomIds);
        for (const [roomId, lease] of this.callLeases) {
            if (wanted.has(roomId)) continue;
            lease.release();
            this.callLeases.delete(roomId);
        }
        for (const roomId of wanted) {
            if (!this.callLeases.has(roomId)) this.callLeases.set(roomId, this.leases.acquire(roomId, "call"));
        }
    }

    /**
     * Load the Space someone is looking at first: its own state, and its channels, so they appear before the rest of
     * the account is listed. The channels of subspaces the user has joined are included, as the Space shows them too.
     * The channels stay subscribed when they go Home.
     * @param spaceId - The Space, or null for Home and other views without one.
     */
    public setActiveSpace(spaceId: string | null): void {
        const previous = this.spaceLease;
        if (!spaceId?.startsWith("!")) {
            this.spaceLease = undefined;
            previous?.release();
            return;
        }
        if (!this.slidingSync) {
            this.pendingActiveSpace = spaceId;
            return;
        }
        if (previous?.roomId !== spaceId) {
            this.spaceLease = this.leases.acquire(spaceId, "space");
            previous?.release();
        }
        this.activeSpaceId = spaceId;
        this.refreshSpaceChannels();
    }

    /**
     * Note a change to a room in the active Space's tree: a Space's children, a room arriving, being upgraded or
     * turning out to be a Space, or the user joining or leaving a subspace. A change a sync response brings is read
     * once the response has been applied, when the SDK has stored every room and worked out every membership. Any
     * other change, such as rooms restored from this device before the first response, is read after a short pause.
     */
    private markSpaceTreeChanged(roomId: string | undefined): void {
        if (!roomId || !this.spaceTree.has(roomId)) return;
        this.spaceTreeChanged = true;
        this.scheduleSpaceTreeRead();
    }

    /** Read changes made outside a response after a short pause, or once a stalled response is given up on. */
    private scheduleSpaceTreeRead(): void {
        if (this.spaceTreeTimer !== undefined || !this.spaceTreeChanged) return;
        const applying = this.applyingSince !== undefined;
        if (applying && Date.now() - this.applyingSince! < RESPONSE_STALL_MS) {
            // Complete reads it. The timer only guards against a response that never completes.
            this.spaceTreeTimer = setTimeout(
                () => {
                    this.spaceTreeTimer = undefined;
                    this.scheduleSpaceTreeRead();
                },
                RESPONSE_STALL_MS - (Date.now() - this.applyingSince!),
            );
            return;
        }
        this.spaceTreeTimer = setTimeout(() => {
            this.spaceTreeTimer = undefined;
            if (this.applyingSince !== undefined && Date.now() - this.applyingSince < RESPONSE_STALL_MS) {
                this.scheduleSpaceTreeRead();
                return;
            }
            this.applyingSince = undefined;
            if (this.spaceTreeChanged) this.refreshSpaceChannels();
        }, SPACE_TREE_SETTLE_MS);
    }

    /** Forget the Space tree's pending reads, such as when the connection stops or is replaced. */
    private stopFollowingSpaceTree(): void {
        this.spaceTreeChanged = false;
        this.applyingSince = undefined;
        if (this.spaceTreeTimer !== undefined) clearTimeout(this.spaceTreeTimer);
        this.spaceTreeTimer = undefined;
        this.sortedChildren.clear();
    }

    private readonly onSpaceState = (event: MatrixEvent): void => {
        const type = event.getType();
        // A child event can change without being replaced, such as when it is redacted, so the order is dropped.
        if (type === EventType.SpaceChild) this.sortedChildren.delete(event.getRoomId()!);
        if (type === EventType.SpaceChild || type === EventType.RoomCreate || type === EventType.RoomTombstone) {
            this.markSpaceTreeChanged(event.getRoomId());
        }
    };

    private readonly onRoomStored = (room: Room): void => {
        this.absentRooms.delete(room.roomId);
        this.unsuppliedRooms.delete(room.roomId);
        this.markSpaceTreeChanged(room.roomId);
    };

    private readonly onMyMembership = (room: Room): void => {
        // A room rejoined since is the user's again.
        if (room.getMyMembership() === KnownMembership.Join) this.leftWhileAway.delete(room.roomId);
        this.markSpaceTreeChanged(room.roomId);
    };

    /**
     * Demanded state is here once an answer to a request naming it has been applied. An answer to an older request,
     * sent before the state was demanded, does not name it, so cannot make the demand ready.
     */
    private readonly onStateApplied = (response: MSC3575SlidingSyncResponse): void => {
        const slidingSync = this.slidingSync;
        const sent = slidingSync?.getRequestForResponse(response);
        if (!slidingSync || !sent) return;
        // What an answer brought counts only as far as the room is still subscribed with it: the subscription may
        // have narrowed, such as when its demanded state lost its room, while the answer was being applied.
        // Both ways round: a wildcard answer brings every entry the current subscription names, and the current one
        // may itself be the wider.
        const keptCurrent = (roomId: string, answered: readonly (readonly string[])[]): (readonly string[])[] =>
            requiredStateOfBoth(answered, this.currentRequiredState(roomId));
        for (const [roomId, subscription] of sent.roomSubscriptions) {
            if (this.client?.getRoom(roomId) && slidingSync.getRoomSubscriptions().has(roomId)) {
                this.appliedCoverage.set(roomId, keptCurrent(roomId, subscription.required_state ?? []));
            }
        }
        for (const roomId of this.stateDemands.roomIds()) {
            const subscription = sent.roomSubscriptions.get(roomId);
            if (!subscription) continue;
            if (this.client?.getRoom(roomId)) {
                this.stateDemands.answered(roomId, keptCurrent(roomId, subscription.required_state ?? []));
            } else if (!response.rooms?.[roomId] && !this.isSavedBase(roomId)) {
                // Sliding sync serves only rooms the user is in.
                this.stateDemands.absent(roomId);
            }
        }
    };

    // A room's data arrives before the SDK applies it, such as a change of membership: it counts as live once the
    // response has been applied, on Complete.
    private readonly onLiveRoomData = (roomId: string): void => {
        if (!this.liveRooms.has(roomId)) this.arrivingLiveRooms.add(roomId);
    };

    /** Publish the rooms the response just applied had data for. */
    private publishLiveRooms(): void {
        if (this.arrivingLiveRooms.size === 0) return;
        for (const roomId of this.arrivingLiveRooms) this.liveRooms.add(roomId);
        this.arrivingLiveRooms.clear();
        this.notifyArrivals();
    }

    private notifyArrivals(): void {
        for (const listener of this.arrivalListeners) listener();
    }

    /**
     * Ask for the members of a call who are not known yet. The server says who is in each call, but only sends the
     * members behind a room's latest events, and nobody is shown in a call before they are known to be in its room.
     */
    private readUnknownCallers(response: MSC3575SlidingSyncResponse): void {
        const client = this.client;
        if (!client) return;
        for (const [roomId, data] of Object.entries(response.rooms ?? {})) {
            const events = [...(data.required_state ?? []), ...(data.timeline ?? [])];
            if (!events.some((event) => event.type === EventType.GroupCallMemberPrefix)) continue;
            const room = client.getRoom(roomId);
            if (!room) continue;
            const unknown = new Set<string>();
            for (const event of room.currentState.getStateEvents(EventType.GroupCallMemberPrefix)) {
                const sender = event.getSender();
                if (sender && !room.getMember(sender) && isInCall(event.getContent(), event.getTs()))
                    unknown.add(sender);
            }
            for (const stateKey of unknown) {
                this.readRoomState(client, roomId, { type: EventType.RoomMember, stateKey }).catch((error) =>
                    logger.warn(`SlidingSync: could not read who is in the call in ${roomId}`, error),
                );
            }
        }
    }

    /** Redacting a child event, even locally, or cancelling a local redaction, changes it in place. */
    private readonly onSpaceRedaction = (_redaction: MatrixEvent, room: Room): void => {
        this.sortedChildren.delete(room.roomId);
        this.markSpaceTreeChanged(room.roomId);
    };

    private readonly onResponseApplied = (state: SlidingSyncState, response: unknown, error?: Error): void => {
        if (state === SlidingSyncState.RequestFinished) {
            // A response is applied between its arrival and Complete. A failed request applies nothing.
            this.applyingSince = error ? undefined : Date.now();
            if (error) this.endResponseHolds();
            else this.beginResponseHolds();
            if (!error) {
                this.answeredConnection = true;
                this.failures = 0;
                this.forgotten = 0;
            } else {
                this.noteFailure(error);
            }
            if (error) {
                this.arrivingLiveRooms.clear();
                // The server forgot or rejected the connection, which is then started afresh: no room counts as sent
                // on it until the new connection sends it again.
                if ((error as { httpStatus?: number }).httpStatus === 400 && this.liveRooms.size > 0) {
                    this.liveRooms.clear();
                    this.notifyArrivals();
                }
                this.scheduleSpaceTreeRead();
                this.releaseHeldFlush();
            }
        } else if (state === SlidingSyncState.Complete) {
            this.applyingSince = undefined;
            // The answer's rooms are in place. Its receipts and typing still wait for the saved rooms they belong to,
            // which can be most of the account on a resumed start: what the answer brought shows before that.
            if (this.hasSavedRoomsLeft()) this.beginResponseHolds();
            this.releaseHeldFlush();
            this.publishLiveRooms();
            if (response) {
                this.settleDiscoveries(response as MSC3575SlidingSyncResponse);
                this.readUnknownCallers(response as MSC3575SlidingSyncResponse);
            }
            if (this.spaceTreeTimer !== undefined) clearTimeout(this.spaceTreeTimer);
            this.spaceTreeTimer = undefined;
            if (this.listsCoverAccount && this.slidingSync && this.listsOutgrown(this.slidingSync)) {
                // A room joined since spidering finished can push the least active one out of every list. Until
                // the lists grow again, joined channels are subscribed as before.
                this.listsCoverAccount = false;
                this.spaceTreeChanged = true;
                void this.startSpidering(this.slidingSync, SPIDER_BATCH_SIZE, SPIDER_GAP_MS);
            }
            if (this.spaceTreeChanged) this.refreshSpaceChannels();
        }
    };

    /**
     * Settle the channels this response was asked about: a channel it brought is known now, and one it did not is
     * one the server will not send, such as a room the user has never been in.
     */
    private settleDiscoveries(response: MSC3575SlidingSyncResponse): void {
        if (this.discoveries.size === 0) return;
        const asked = this.slidingSync?.getRequestForResponse(response)?.roomSubscriptions;
        if (!asked) return;
        for (const roomId of this.discoveries) {
            if (!asked.has(roomId)) continue;
            this.discoveries.delete(roomId);
            if (!this.client?.getRoom(roomId) && !this.isSavedBase(roomId)) this.unsuppliedRooms.add(roomId);
            this.spaceTreeChanged = true;
        }
    }

    /**
     * The channels to subscribe, of a Space's: those the lists do not keep up to date. A known channel holds a
     * subscription until the lists cover the account, other than one the user is invited to or knocked on, which
     * the invites list has. A channel nobody has seen is asked about once, a few at a time, as sliding sync serves
     * no room the user has never been in. At most {@link MAX_CHANNEL_INTERESTS}: voice channels first, then the rest,
     * each in the Space's order.
     * @param candidates - The Space's channels, in its order.
     */
    private channelInterests(candidates: Iterable<string>): Set<string> {
        // Known voice channels come first, so that in a Space with more channels than are subscribed, who is in its
        // calls is confirmed as it opens rather than once the lists reach those channels.
        const voice: string[] = [];
        const others: string[] = [];
        for (const roomId of candidates) {
            const room = this.client?.getRoom(roomId);
            if (room?.isCallRoom() || room?.isElementVideoRoom()) voice.push(roomId);
            else others.push(roomId);
        }
        const interests = new Set<string>();
        let discovering = 0;
        for (const roomId of [...voice, ...others]) {
            if (interests.size >= MAX_CHANNEL_INTERESTS) break;
            const room = this.client?.getRoom(roomId);
            if (room) {
                // The user's own member event decides, as the SDK reports "leave" for a room it has no membership
                // for yet. Rooms the user has left are not candidates at all.
                const userId = this.client?.getUserId();
                const membership = userId
                    ? room.currentState.getStateEvents(EventType.RoomMember, userId)?.getContent().membership
                    : undefined;
                const invited = membership === KnownMembership.Invite || membership === KnownMembership.Knock;
                if (!invited && !this.listsCoverAccount) interests.add(roomId);
                continue;
            }
            if (this.unsuppliedRooms.has(roomId)) continue;
            // Those already asked about count too, so walking the tree again before an answer asks about no more.
            if (discovering >= MAX_DISCOVERIES) continue;
            discovering++;
            this.discoveries.add(roomId);
            interests.add(roomId);
        }
        // Those no longer wanted are not asked about.
        for (const roomId of this.discoveries) {
            if (!interests.has(roomId)) this.discoveries.delete(roomId);
        }
        return interests;
    }

    /** Whether a list that grows to the whole account now has more rooms than its range covers. */
    private listsOutgrown(slidingSync: SlidingSync): boolean {
        return Object.keys(sssLists).some((listName) => {
            if (FIXED_LISTS.has(listName)) return false;
            const upperBound = slidingSync.getListParams(listName)?.ranges[0]?.[1];
            const count = slidingSync.getListData(listName)?.joinedCount ?? 0;
            return upperBound !== undefined && upperBound < count - 1;
        });
    }

    /**
     * A Space's valid children in the Space's own order, as it shows them. Sorting looks at every child, so the
     * order is kept while the Space's child events are the same ones, which is much cheaper to check.
     */
    private childrenInOrder(space: Room): MatrixEvent[] {
        const events = space.currentState.getStateEvents(EventType.SpaceChild);
        const cached = this.sortedChildren.get(space.roomId);
        if (cached?.events.length === events.length && cached.events.every((event, i) => event === events[i])) {
            return cached.sorted;
        }
        const valid = events.filter((event) => {
            const via = event.getContent().via;
            // A child event without servers to join through is a removed child.
            return event.getStateKey()?.startsWith("!") && Array.isArray(via) && via.length > 0;
        });
        const sorted = sortBy(valid, (event) =>
            getChildOrder(event.getContent().order, event.getTs(), event.getStateKey()!),
        );
        this.sortedChildren.set(space.roomId, { events, sorted });
        return sorted;
    }

    /**
     * Subscribe the channels of the active Space and of the subspaces the user has joined, and stop subscribing ones no
     * longer in it. They are read from the Spaces' state, so a Space whose state has not arrived yet adds none until
     * it does. Upgraded rooms count as their newest version, as the Space shows them. A child that has not arrived
     * yet counts as a channel until it turns out to be a Space.
     */
    private refreshSpaceChannels(): void {
        this.spaceTreeChanged = false;
        const client = this.client;
        const userId = client?.getUserId();
        const dynamicPredecessors = SettingsStore.getValue("feature_dynamic_room_predecessors");
        const channels = new Set<string>();
        // Every room the walk met, including each version of an upgraded one, so the tree is read again when one of
        // them changes.
        const tree = new Set<string>();
        const walked = new Set<string>();
        const queue = this.activeSpaceId ? [this.activeSpaceId] : [];
        let visits = 0;
        while (queue.length > 0 && channels.size < MAX_SPACE_CHANNELS && visits < MAX_SPACE_TREE_VISITS) {
            const spaceId = queue.shift()!;
            tree.add(spaceId);
            walked.add(spaceId);
            // In the Space's own order, so the same channels are kept when there are too many.
            const space = client?.getRoom(spaceId);
            for (const child of space ? this.childrenInOrder(space) : []) {
                if (channels.size >= MAX_SPACE_CHANNELS || ++visits > MAX_SPACE_TREE_VISITS) break;
                const childId = child.getStateKey()!;
                tree.add(childId);
                const versions = client?.getRoomUpgradeHistory(childId, true, dynamicPredecessors) ?? [];
                for (const version of versions) tree.add(version.roomId);
                const room = versions.at(-1) ?? client?.getRoom(childId);
                const roomId = room?.roomId ?? childId;
                if (walked.has(roomId) || channels.has(roomId)) continue;
                // A replacement nobody has seen yet is subscribed, so it can arrive, whether it is a channel or a
                // subspace. Until then the room it replaces stands in for it, as the Space shows it.
                const replacement = room?.currentState
                    .getStateEvents(EventType.RoomTombstone, "")
                    ?.getContent().replacement_room;
                if (typeof replacement === "string" && replacement.startsWith("!") && !client?.getRoom(replacement)) {
                    tree.add(replacement);
                    if (channels.size < MAX_SPACE_CHANNELS) channels.add(replacement);
                }
                if (room?.isSpaceRoom()) {
                    if (room.getMyMembership() === KnownMembership.Join) {
                        walked.add(roomId);
                        queue.push(roomId);
                    }
                    continue;
                }
                // Rooms the user has left are not shown. The SDK reports "leave" for a room it has no membership
                // for yet, so the user's own member event decides.
                const membership = userId
                    ? room?.currentState.getStateEvents(EventType.RoomMember, userId)?.getContent().membership
                    : undefined;
                if (membership === KnownMembership.Leave || membership === KnownMembership.Ban) continue;
                // Once the lists cover the whole account, they keep a joined channel up to date already.
                if (this.listsCoverAccount && room?.getMyMembership() === KnownMembership.Join) continue;
                if (channels.size < MAX_SPACE_CHANNELS) channels.add(roomId);
            }
        }
        this.spaceTree = tree;
        // Channels this device saved, but has not applied yet, are applied while the page is idle, so the Space's
        // channel list fills without waiting for the server.
        const slidingSync = this.slidingSync;
        const saved = [...channels].filter(
            (roomId) =>
                !this.savedChannelsAsked.has(roomId) && !client?.getRoom(roomId) && slidingSync?.hasSavedRoom(roomId),
        );
        for (const roomId of saved) this.savedChannelsAsked.add(roomId);
        if (saved.length > 0) void slidingSync!.restoreSavedRooms(saved, true);
        // Only the Spaces in the tree keep their order, so visiting many Spaces does not grow it.
        for (const spaceId of this.sortedChildren.keys()) {
            if (!walked.has(spaceId)) this.sortedChildren.delete(spaceId);
        }
        const interests = this.channelInterests(channels);
        if (interests.size === this.spaceChannels.size && [...interests].every((id) => this.spaceChannels.has(id))) {
            return;
        }
        this.spaceChannels = interests;
        // Sent with the next batch: the channel someone opens next is urgent, and carries these along with it.
        this.scheduleFlush(false);
    }

    /** Replace discovery state with the normal subscription once encryption state is known. */
    private upgradeDiscoveredRoom(room: Room): void {
        const preparation = this.initialTimelines.get(room.roomId);
        if (preparation?.phase === "expanding" || (preparation?.phase === "initial" && preparation.needsExpansion))
            return;
        if (!this.bootstrapRooms.delete(room.roomId)) return;
        this.scheduleFlush(true);
    }

    /**
     * Retrieve all rooms on the user's account. Retrieval is gradual over time.
     * This function MUST be called BEFORE the first sync request goes out.
     * @param batchSize The number of rooms to return in each request.
     * @param gapBetweenRequestsMs The number of milliseconds to wait between requests.
     */
    private async startSpidering(
        slidingSync: SlidingSync,
        batchSize: number,
        gapBetweenRequestsMs: number,
        bootstrap = false,
    ): Promise<void> {
        // The manager has created several lists (see `sssLists` in this file), all of which will be spidered simultaneously.
        // There are multiple lists to ensure that we can populate invites/favourites/DMs sections immediately, rather than
        // potentially waiting minutes if they are all very old rooms (and hence are returned last by the server). In this
        // way, the lists are effectively priority requests. We don't actually care which room goes into which list at this
        // point, as the RoomListStore will calculate this based on the returned data.

        // copy the initial set of list names and ranges, we'll keep this map updated.
        const listToUpperBound = new Map(
            Object.keys(sssLists)
                .filter((listName) => !FIXED_LISTS.has(listName))
                .map((listName) => {
                    return [
                        listName,
                        slidingSync.getListParams(listName)?.ranges[0][1] ?? sssLists[listName].ranges[0][1],
                    ];
                }),
        );
        logger.debug("startSpidering:", listToUpperBound);

        // listen for a response from the server. ANY 200 OK will do here, as we assume that it is ACKing
        // the request change we have sent out. TODO: this may not be true if you concurrently subscribe to a room :/
        // but in that case, for spidering at least, it isn't the end of the world as request N+1 includes all indexes
        // from request N.
        const lifecycle = async (
            state: SlidingSyncState,
            _: MSC3575SlidingSyncResponse | null,
            err?: Error,
        ): Promise<void> => {
            if (state !== SlidingSyncState.Complete || err) return;
            // Complete precedes account-data extensions. Yield before expanding the background lists.
            await sleep(gapBetweenRequestsMs);
            if (this.slidingSync !== slidingSync) {
                slidingSync.off(SlidingSyncEvent.Lifecycle, lifecycle);
                return;
            }

            // Keep the next native response focused while a membership-only destination expands.
            if ([...this.initialTimelines.values()].some((preparation) => preparation.phase === "expanding")) return;

            for (const roomId of this.bootstrapRooms) {
                const room = this.client?.getRoom(roomId);
                if (!room) continue;
                this.upgradeDiscoveredRoom(room);
            }

            if (bootstrap) {
                bootstrap = false;
                for (const [name, normal] of Object.entries(sssLists)) {
                    const current = slidingSync.getListParams(name) ?? this.listDefinition(name);
                    const upperBound = FIXED_LISTS.has(name)
                        ? normal.ranges[0][1]
                        : Math.max(current.ranges[0][1], normal.ranges[0][1]);
                    slidingSync.setList(name, {
                        ...current,
                        ranges: [[0, upperBound]],
                        timeline_limit: normal.timeline_limit,
                    });
                    if (!FIXED_LISTS.has(name)) listToUpperBound.set(name, upperBound);
                }
                return;
            }

            // for all lists with total counts > range => increase the range
            let hasSetRanges = false;
            listToUpperBound.forEach((currentUpperBound, listName) => {
                const totalCount = slidingSync.getListData(listName)?.joinedCount || 0;
                if (currentUpperBound < totalCount - 1) {
                    // increment the upper bound
                    const newUpperBound = Math.min(currentUpperBound + batchSize, totalCount - 1);
                    logger.debug(`startSpidering: ${listName} ${currentUpperBound} => ${newUpperBound}`);
                    listToUpperBound.set(listName, newUpperBound);
                    // make the next request. This will only send the request when this callback has finished, so if
                    // we set all the list ranges at once we will only send 1 new request.
                    slidingSync.setListRanges(listName, [[0, newUpperBound]]);
                    hasSetRanges = true;
                }
            });
            if (!hasSetRanges && this.bootstrapRooms.size === 0) {
                // finish spidering
                slidingSync.off(SlidingSyncEvent.Lifecycle, lifecycle);
                // The open Space's channels the lists now cover need no subscription of their own.
                this.listsCoverAccount = true;
                markStartup("account_current");
                // Every room is known: history may now be fetched to make their counts exact.
                this.countEngine?.allowRecovery();
                this.notifyArrivals();
                if (this.activeSpaceId) this.refreshSpaceChannels();
            }
        };
        slidingSync.on(SlidingSyncEvent.Lifecycle, lifecycle);
    }

    /**
     * Set up the Sliding Sync instance; configures the end point and starts spidering.
     * The sliding sync endpoint is derived the following way:
     *   1. The user-defined sliding sync proxy URL (legacy, for backwards compatibility)
     *   2. The client `well-known` sliding sync proxy URL [declared at the unstable prefix](https://github.com/matrix-org/matrix-spec-proposals/blob/kegan/sync-v3/proposals/3575-sync.md#unstable-prefix)
     *   3. The homeserver base url (for native server support)
     * @param client The MatrixClient to use
     * @param initialRoomId Resolved room ID to prioritise on the first request; aliases must be resolved first.
     * @param prefetch Last Space and channel to load alongside the small Home lists, without selecting either.
     * @returns A working Sliding Sync or undefined
     */
    public async setup(
        client: MatrixClient,
        initialRoomId?: string,
        prefetch?: { roomId?: string; spaceId?: string },
        adoption?: ResumeAdoption,
    ): Promise<SlidingSync | undefined> {
        // Used by the cache set-up and the snapshot loader, only for the client it was made for.
        this.adoption = adoption;
        // A connection resumed from a checkpoint continues with its saved lists, and its saved rooms stand until the
        // server says otherwise.
        const resumed = adoption?.client === client && !adoption.cache.isClosed ? adoption.checkpoint : undefined;
        const slidingSync = this.configure(client, client.baseUrl, initialRoomId, resumed?.lists);
        if (resumed) this.savedBase = new Set(Object.keys(adoption?.snapshot?.rooms ?? {}));
        this.roomsShownFirst = [initialRoomId, prefetch?.roomId, prefetch?.spaceId].filter(
            (roomId): roomId is string => !!roomId?.startsWith("!"),
        );
        if (initialRoomId?.startsWith("!")) {
            this.beginInitialTimeline(initialRoomId);
            // The room view takes its own lease once it opens; this keeps the destination until then.
            this.leases.prefetch(initialRoomId);
        } else if (prefetch) {
            const hinted = new Set<string>();
            if (prefetch.roomId?.startsWith("!") && prefetch.roomId !== prefetch.spaceId) {
                hinted.add(prefetch.roomId);
                this.beginInitialTimeline(prefetch.roomId);
                this.leases.prefetch(prefetch.roomId);
            }
            if (prefetch.spaceId?.startsWith("!")) {
                hinted.add(prefetch.spaceId);
                // Spaces need their child graph and metadata, without conversation history.
                this.expectedSpaces.add(prefetch.spaceId);
                this.leases.prefetch(prefetch.spaceId);
                this.activeSpaceId = prefetch.spaceId;
                this.refreshSpaceChannels();
            }
            // Saved hints may refer to rooms the account has since left. Drop absent hints
            // after the first response so they cannot keep background discovery pending.
            const onFirstResponse = (
                state: SlidingSyncState,
                response: MSC3575SlidingSyncResponse | null,
                error?: Error,
            ): void => {
                if (state !== SlidingSyncState.Complete || !response || error) return;
                slidingSync.off(SlidingSyncEvent.Lifecycle, onFirstResponse);
                if (this.slidingSync !== slidingSync) return;
                for (const roomId of hinted) {
                    if (response.rooms?.[roomId] || this.isSavedBase(roomId)) continue;
                    this.bootstrapRooms.delete(roomId);
                    this.expectedSpaces.delete(roomId);
                    this.leases.cancelPrefetch(roomId);
                }
                this.applySubscriptions(slidingSync);
            };
            slidingSync.on(SlidingSyncEvent.Lifecycle, onFirstResponse);
        }
        if (this.pendingActiveSpace) {
            const spaceId = this.pendingActiveSpace;
            this.pendingActiveSpace = undefined;
            this.setActiveSpace(spaceId);
        }
        for (const [roomId, hold] of this.roomHolds) {
            // A lease from the previous connection is already void; one taken since this one began is replaced.
            hold.lease?.release();
            hold.lease = this.leases.acquire(roomId, "view");
        }
        // The first request must carry the destination, so apply its subscription now rather than in a batch.
        this.applySubscriptions(slidingSync);
        this.attachCache(client, slidingSync);
        logger.info("Simplified Sliding Sync activated at", client.baseUrl);
        // A resumed connection's lists only grow where the account outgrew them.
        void this.startSpidering(slidingSync, SPIDER_BATCH_SIZE, SPIDER_GAP_MS, !resumed);
        return slidingSync;
    }

    /**
     * What to show at startup before the server answers: the rooms and account data this device saved in the
     * previous session. Passed to the SDK as `slidingSyncSnapshot` when the client starts.
     * @param client - The client being started; must be the one {@link setup} was given.
     */
    public snapshotLoader(client: MatrixClient): (() => Promise<SlidingSyncSnapshot | null>) | undefined {
        const cache = this.cache;
        if (!cache || this.client !== client) return undefined;
        // An early read is used by the cache that made it. One made for another client is let go.
        if (this.prefetched && this.prefetched.cache !== cache) void this.prefetched.cache.dispose();
        this.prefetched = undefined;
        // A resumable start shows exactly the rows its checkpoint was validated with, once.
        const adoption = this.adoption?.cache === cache ? this.adoption : undefined;
        this.adoption = undefined;
        let consumed = false;
        return async () => {
            if (consumed) throw new Error("The saved snapshot was already consumed");
            consumed = true;
            // Fenced since set-up, and its rows could not be deleted: they are not shown.
            const [userId, deviceId] = [client.getUserId(), client.getDeviceId()];
            if (userId && deviceId && ResumeSession.instance.isOrphaned(userId, deviceId)) {
                if (adoption?.checkpoint) throw new Error("The rows of the saved position are gone");
                return null;
            }
            const read = adoption ? adoption.snapshot : await cache.adopt(undefined);
            // Deleted meanwhile, such as by a logout in another window: nothing saved is shown.
            const snapshot = cache.isClosed ? null : read;
            // A saved position is never resumed without the rows it was saved with.
            if (adoption?.checkpoint && !snapshot) throw new Error("The rows of the saved position are gone");
            // Restored rooms show the counts they had, worked out from what was saved with them.
            if (snapshot && this.client === client) this.countEngine?.useSaved(cache.restoredCounts);
            // Saved profiles go in before any profile change the first response brings is applied over them.
            if (adoption && cache.restoredProfiles.size > 0) {
                await client.store.storeUserProfiles(new Map(cache.restoredProfiles));
            }
            // The room and Space the app opens at start are shown before the rest, then the calls people are in, so a
            // voice channel does not look empty until its turn comes.
            if (snapshot) snapshot.priorityRoomIds = [...this.roomsShownFirst, ...roomsInCall(snapshot.rooms)];
            return snapshot;
        };
    }

    /**
     * Adopt the rows read early for a resumable start, checked against the owner's context, before {@link setup}.
     * Rows that do not match are deleted and the start goes without a position.
     * @param client - The client about to be set up.
     * @param context - The owner's frozen context.
     * @returns The adoption to pass to {@link setup}, or undefined when ownership or the cache was lost meanwhile:
     *     the plan is cancelled.
     */
    public async adoptForResume(client: MatrixClient, context: ResumeContext): Promise<ResumeAdoption | undefined> {
        const session = ResumeSession.instance;
        const generation = session.generation;
        const userId = client.getUserId();
        const deviceId = client.getDeviceId();
        if (!userId || !deviceId || session.isOrphaned(userId, deviceId)) return undefined;
        let cache = this.prefetched?.client === client ? this.prefetched.cache : undefined;
        if (!cache || cache.isClosed) {
            if (this.prefetched) void this.prefetched.cache.dispose();
            cache = new SlidingSyncCache(userId, deviceId);
            this.prefetched = { client, cache };
        }
        const snapshot = await cache.adopt(context);
        if (!session.isOwner || !session.isCurrent(generation) || cache.isClosed) return undefined;
        const checkpoint = snapshot ? cache.checkpoint : undefined;
        return { client, cache, context, snapshot, checkpoint, generation };
    }

    /**
     * Start reading the rooms this device saved, while the client's stores and crypto are still being opened, so
     * they are ready to show as soon as sync starts. {@link setup} then uses the same cache.
     * @param client - The client about to be set up.
     */
    public prefetchSnapshot(client: MatrixClient): void {
        const userId = client.getUserId();
        const deviceId = client.getDeviceId();
        if (!userId || !deviceId) return;
        // An earlier read nobody used is dropped; the cache in use stays.
        if (this.prefetched && this.prefetched.cache !== this.cache) void this.prefetched.cache.dispose();
        // Rows a fenced session could not delete are never shown: deleting them is tried again instead.
        if (ResumeSession.instance.isOrphaned(userId, deviceId)) {
            this.prefetched = undefined;
            void ResumeSession.instance
                .invalidate(userId, deviceId)
                .catch((error) => logger.warn("SlidingSync: could not delete the rows of a fenced session", error));
            return;
        }
        const cache = new SlidingSyncCache(userId, deviceId);
        // Only read here: the rows are checked once it is known whether this start resumes.
        void cache.read().catch(() => undefined);
        this.prefetched = { client, cache };
    }

    /**
     * Whether this device has rooms saved from sliding sync for a client, as read early by {@link prefetchSnapshot}.
     * @param client - The client.
     * @returns False when nothing was read early for it, or nothing was saved.
     */
    public async hasPrefetchedSnapshot(client: MatrixClient): Promise<boolean> {
        const prefetched = this.prefetched;
        if (!prefetched || prefetched.client !== client) return false;
        // Only rows that could be shown count: anything else makes the server's answer decide.
        return prefetched.cache.hasUsableRows();
    }

    /** Let go of the saved rooms read before set-up, such as when the client syncs without sliding sync after all. */
    public discardPrefetchedSnapshot(): void {
        if (this.prefetched && this.prefetched.cache !== this.cache) void this.prefetched.cache.dispose();
        this.prefetched = undefined;
    }

    /** Keep what this connection learns on this device, for the next start. */
    private attachCache(client: MatrixClient, slidingSync: SlidingSync): void {
        const userId = client.getUserId();
        const deviceId = client.getDeviceId();
        const previous = this.cache;
        // An early read for this client is adopted, unless its saved data was deleted meanwhile. One for another
        // client, or a deleted one, is let go.
        let prefetched: SlidingSyncCache | undefined;
        if (this.adoption?.client === client && !this.adoption.cache.isClosed) {
            prefetched = this.adoption.cache;
        } else if (this.prefetched?.client === client && !this.prefetched.cache.isClosed) {
            prefetched = this.prefetched.cache;
        } else if (this.prefetched) {
            void this.prefetched.cache.dispose();
            this.prefetched = undefined;
        }
        if (previous !== prefetched) void previous?.dispose();
        // Rows a fenced session could not delete are neither shown nor written to until deleting them succeeds.
        const orphaned = !!userId && !!deviceId && ResumeSession.instance.isOrphaned(userId, deviceId);
        if (orphaned) {
            void prefetched?.dispose();
            if (this.prefetched?.cache === prefetched) this.prefetched = undefined;
            prefetched = undefined;
        }
        // Only an adopted cache checkpoints: it was checked against the owner's context.
        const adoption =
            this.adoption?.client === client && this.adoption.cache === prefetched ? this.adoption : undefined;
        this.cache = orphaned
            ? undefined
            : (prefetched ?? (userId && deviceId ? new SlidingSyncCache(userId, deviceId) : undefined));
        this.resumeStart = undefined;
        const cache = this.cache;
        if (!cache) return;
        const responses = adoption
            ? new CheckpointResponses(client, slidingSync, cache, adoption.context, adoption.generation, {
                  onGone: (roomIds) => this.markLeftWhileAway(client, cache, roomIds),
                  onReconciled: (joined) => this.publishConfirmedRooms(slidingSync, joined),
                  holdRooms: this.holdForSavedRooms,
              })
            : undefined;
        if (responses && adoption) {
            // Each adopted room's anchor is read now, before a commit can trim its saved timeline and move it.
            const anchors = new Map<string, string>();
            for (const roomId of Object.keys(adoption.snapshot?.rooms ?? {})) {
                const anchor = cache.historyAnchor(roomId);
                if (anchor) anchors.set(roomId, anchor);
            }
            const session = ResumeSession.instance;
            this.resumeStart = {
                client,
                slidingSync,
                resume: responses.resume(adoption.checkpoint?.pos),
                historyRepair: new HistoryAnchorRepair(
                    client,
                    anchors,
                    () => session.isOwner && session.isCurrent(adoption.generation) && this.slidingSync === slidingSync,
                    (roomId) => this.markLeftWhileAway(client, cache, [roomId]),
                ),
            };
        }

        const onRoomData = (roomId: string, data: MSC3575RoomData): void => {
            cache.observeRoomData(roomId, data);
        };
        const onAccountData = (event: MatrixEvent): void => cache.observeAccountData(event);
        const onRoomAccountData = (event: MatrixEvent, room: Room): void =>
            cache.observeRoomAccountData(room.roomId, event);
        const onReceipt = (event: MatrixEvent, room: Room): void => cache.observeReceipt(room.roomId, event);
        const countEngine = this.countEngine;
        // Hidden or closing pages may not run another task, so the write starts in this one, with the counts that
        // are ready published first so they are saved with their rooms.
        const flushNow = (): void => {
            countEngine?.finishPending();
            cache.flushNow();
        };
        const onPageHidden = (): void => {
            if (document.visibilityState === "hidden") flushNow();
        };
        const onPageHide = (): void => flushNow();
        // Account data and receipts are watched from the first Prepared state onwards. Restoring the saved
        // session announces the same events, which need not be saved again.
        let watchingClient = false;
        const watchClient = (): void => {
            if (watchingClient) return;
            watchingClient = true;
            client.on(ClientEvent.AccountData, onAccountData);
            client.on(RoomEvent.AccountData, onRoomAccountData);
            client.on(RoomEvent.Receipt, onReceipt);
        };
        const onSync = (state: SyncState): void => {
            if (state === SyncState.Prepared || state === SyncState.Syncing) watchClient();
        };
        let checking = false;
        // The saved rooms still to check; all of them until the first check.
        let unchecked: ReadonlySet<string> | undefined;
        const onComplete = (state: SlidingSyncState, _response: unknown, error?: Error): void => {
            if (checking || state !== SlidingSyncState.Complete || error) return;
            checking = true;
            const candidates = unchecked ?? new Set(cache.restoredRoomIds);
            void this.dropRoomsLeftWhileAway(client, slidingSync, cache, candidates).then((remaining) => {
                checking = false;
                unchecked = remaining;
                if (remaining.size === 0) slidingSync.off(SlidingSyncEvent.Lifecycle, onComplete);
            });
        };
        slidingSync.on(SlidingSyncEvent.RoomData, onRoomData);
        // A checkpointing connection checks which rooms the user left within each response, before committing it.
        if (!responses) slidingSync.on(SlidingSyncEvent.Lifecycle, onComplete);
        // A checkpointing connection saves only what the server sent, read from each response: never what the client
        // announces, such as restored, local or implied events.
        if (!responses) client.on(ClientEvent.Sync, onSync);
        document.addEventListener("visibilitychange", onPageHidden);
        window.addEventListener("pagehide", onPageHide);
        // Each room's notification count ledger is saved with it, as its counts were last published. A checkpoint
        // waits for the counts a response left to work out, in bounded turns.
        cache.setCountsSource(
            (roomId) => countEngine?.save(roomId),
            responses && countEngine ? () => countEngine.drainPending() : undefined,
        );
        countEngine?.setChangeListener((roomId) => cache.observeCounts(roomId));
        // A room changed by a response is written once the whole response is applied, receipts included. A
        // checkpointing connection commits each response instead, before its position is acknowledged.
        const onResponse = (state: SlidingSyncState, response: unknown, error?: Error): void => {
            if (state === SlidingSyncState.RequestFinished && response && !error) cache.beginResponse();
        };
        const onApplied = (): void => cache.endResponse();
        if (!responses) {
            slidingSync.on(SlidingSyncEvent.Lifecycle, onResponse);
            slidingSync.on(SlidingSyncEvent.Applied, onApplied);
        }
        this.detachCache = (): void => {
            responses?.detach();
            // The last write still checks each room's counts are ready: those that are, are published first.
            countEngine?.finishPending();
            countEngine?.setChangeListener(undefined);
            slidingSync.off(SlidingSyncEvent.Lifecycle, onResponse);
            slidingSync.off(SlidingSyncEvent.Applied, onApplied);
            slidingSync.off(SlidingSyncEvent.RoomData, onRoomData);
            slidingSync.off(SlidingSyncEvent.Lifecycle, onComplete);
            client.off(ClientEvent.Sync, onSync);
            client.off(ClientEvent.AccountData, onAccountData);
            client.off(RoomEvent.AccountData, onRoomAccountData);
            client.off(RoomEvent.Receipt, onReceipt);
            document.removeEventListener("visibilitychange", onPageHidden);
            window.removeEventListener("pagehide", onPageHide);
            const disposal = cache.dispose().finally(() => cache.setCountsSource(undefined));
            this.cacheDisposal = disposal.catch((error) =>
                logger.warn("SlidingSync: could not close the cache", error),
            );
        };
    }

    /**
     * Where a checkpointing connection starts: the saved position, or a new connection that earns its first
     * checkpoint. Undefined unless the client was set up with an adoption of its saved rows.
     * @param client - The client set up.
     */
    public resumeFor(client: MatrixClient): SlidingSyncResume | undefined {
        const start = this.resumeStart;
        return start?.client === client && start.slidingSync === this.slidingSync ? start.resume : undefined;
    }

    /**
     * What finds the history tokens a checkpointing connection's restored timelines lost when their saved timelines
     * were trimmed. Undefined unless the client was set up with an adoption of its saved rows.
     * @param client - The client set up.
     */
    public historyRepairFor(client: MatrixClient): HistoryAnchorRepair | undefined {
        const start = this.resumeStart;
        return start?.client === client && start.slidingSync === this.slidingSync ? start.historyRepair : undefined;
    }

    /** The open cache of the session being started or synced, if any: fencing it beats deleting its database. */
    public get liveCache(): SlidingSyncCache | undefined {
        const cache = this.cache ?? this.adoption?.cache ?? this.prefetched?.cache;
        return cache && !cache.isClosed ? cache : undefined;
    }

    /**
     * Stop syncing and let the cache go, waiting for its last write. For handing the session to another window or
     * logging out, where nothing may be written after this resolves.
     */
    public async shutdown(): Promise<void> {
        this.slidingSync?.stop();
        this.detachCache?.();
        this.detachCache = undefined;
        await this.cacheDisposal;
    }

    /**
     * Treat saved rooms the user is no longer in as left: they left, were removed, or the room was forgotten while
     * this device was away. Sliding sync does not say that a room has gone, so the server's list of joined rooms is
     * asked after the first response. The rooms are shown as left, as a regular sync shows rooms the user has left,
     * and are not saved again.
     * @param candidates - The saved rooms to check.
     * @returns The rooms to check again after the next response; none once the check is over for this connection.
     */
    private async dropRoomsLeftWhileAway(
        client: MatrixClient,
        slidingSync: SlidingSync,
        cache: SlidingSyncCache,
        candidates: ReadonlySet<string>,
    ): Promise<ReadonlySet<string>> {
        // Responses are processed only once saved rooms are restored, so by now it is known whether there were any.
        if (candidates.size === 0) return candidates;
        // Data sliding sync reports while the list is fetched may be newer than the list, such as a room rejoined
        // meanwhile, or older, such as a room left meanwhile. Those rooms are checked again after the next response.
        const reported = new Set<string>();
        const onRoomData = (roomId: string): void => void reported.add(roomId);
        slidingSync.on(SlidingSyncEvent.RoomData, onRoomData);
        let joined: Set<string>;
        try {
            joined = new Set((await client.getJoinedRooms()).joined_rooms);
        } catch (error) {
            logger.warn("SlidingSync: could not check which saved rooms the user is still in", error);
            return candidates;
        } finally {
            slidingSync.off(SlidingSyncEvent.RoomData, onRoomData);
        }
        if (this.slidingSync !== slidingSync || this.client !== client) return new Set();
        const recheck = new Set<string>();
        const gone: string[] = [];
        for (const roomId of candidates) {
            if (joined.has(roomId)) continue;
            // An invite is the server's to report.
            if (client.getRoom(roomId)?.getMyMembership() === KnownMembership.Invite) continue;
            if (reported.has(roomId)) recheck.add(roomId);
            else gone.push(roomId);
        }
        this.markLeftWhileAway(client, cache, gone);
        return recheck;
    }

    /** Show saved rooms the user is no longer in as left, as regular sync shows them, and stop saving them. */
    private markLeftWhileAway(client: MatrixClient, cache: SlidingSyncCache, gone: readonly string[]): void {
        if (gone.length === 0) return;
        logger.info(`SlidingSync: ${gone.length} saved rooms are no longer joined`);
        for (const roomId of gone) {
            this.leftWhileAway.add(roomId);
            const room = client.getRoom(roomId);
            if (room && room.getMyMembership() !== KnownMembership.Leave)
                room.updateMyMembership(KnownMembership.Leave);
        }
        cache.forgetRooms(gone);
        this.notifyArrivals();
    }

    /**
     * A resumed connection's saved rooms the server confirmed the user is in are as live as the rooms it sent: it
     * sends only what changed.
     */
    private publishConfirmedRooms(slidingSync: SlidingSync, joined: ReadonlySet<string>): void {
        if (this.slidingSync !== slidingSync) return;
        let published = false;
        for (const roomId of this.savedBase) {
            if (!joined.has(roomId) || this.liveRooms.has(roomId) || !this.client?.getRoom(roomId)) continue;
            this.liveRooms.add(roomId);
            published = true;
        }
        if (published) this.notifyArrivals();
    }

    /**
     * Check if the server "natively" supports sliding sync (with an unstable endpoint).
     * @param client The MatrixClient to use
     * @returns Whether the "native" (unstable) endpoint is supported
     */
    public async nativeSlidingSyncSupport(client: MatrixClient): Promise<boolean> {
        // Per https://github.com/matrix-org/matrix-spec-proposals/pull/3575/files#r1589542561
        // `client` can be undefined/null in tests for some reason.
        // A response that lists no unstable features at all gives undefined, which means no.
        const support = (await client?.doesServerSupportUnstableFeature("org.matrix.simplified_msc3575")) === true;
        if (support) {
            logger.log("nativeSlidingSyncSupport: org.matrix.simplified_msc3575 sliding sync advertised as unstable");
        }
        return support;
    }

    /**
     * Whether a client syncs with sliding sync: it was set up for it, rather than falling back to regular sync, such
     * as because its server offers no sliding sync.
     * @param client - The client.
     */
    public isActiveFor(client: MatrixClient | null | undefined): boolean {
        return !!client && this.client === client && this.slidingSync !== undefined;
    }

    /**
     * Ask whether a client's server offers sliding sync. The answer is kept for the settings, and on this device for
     * the next start ({@link knownServerSupport}).
     * @param client - The client.
     * @returns Whether it does, or undefined when it could not be asked, such as while offline.
     */
    public async serverOffersSlidingSync(client: MatrixClient): Promise<boolean | undefined> {
        let supported: boolean;
        try {
            supported = await this.nativeSlidingSyncSupport(client);
        } catch (error) {
            logger.warn("SlidingSync: could not ask whether the server offers sliding sync", error);
            return undefined;
        }
        SlidingSyncManager.serverSupportsSlidingSync = supported;
        try {
            localStorage.setItem(supportKey(client), String(supported));
        } catch (error) {
            // Storage is full, say. An answer that cannot be updated is dropped rather than left stale, so the next
            // start asks the server again.
            logger.warn("SlidingSync: could not keep whether the server offers sliding sync", error);
            try {
                localStorage.removeItem(supportKey(client));
            } catch {
                // Nothing more can be done.
            }
        }
        return supported;
    }

    /**
     * Note a request that failed. Failures showing that sliding sync does not work there, though the server offers
     * it, let sliding sync go on this device for a while ({@link isUnusable}) and tell the listeners: an endpoint that
     * is not there before the server has answered at all, or such failures and rejections several times in a row.
     */
    private noteFailure(error: Error): void {
        const client = this.client;
        const { httpStatus, errcode } = error as { httpStatus?: number; errcode?: string };
        // No answer at all, such as while offline, says nothing about sliding sync.
        if (!client || httpStatus === undefined) return;
        const absent = httpStatus === 404 || httpStatus === 405 || httpStatus === 501 || errcode === "M_UNRECOGNIZED";
        // A server may forget a connection, which then starts afresh; one that forgets the fresh one as well rejects it.
        const unknown = httpStatus === 400 && errcode === "M_UNKNOWN_POS";
        if (unknown) this.forgotten += 1;
        const rejected = httpStatus === 400 && (!unknown || this.forgotten > 1);
        if (!absent && !rejected) return;
        this.failures += 1;
        if (!(absent && !this.answeredConnection) && this.failures < FAILURES_BEFORE_UNUSABLE) return;
        logger.warn(`SlidingSync: the server offers sliding sync, but it failed: ${httpStatus} ${errcode ?? ""}`);
        try {
            localStorage.setItem(unusableKey(client), String(Date.now() + UNUSABLE_RETRY_MS));
        } catch (storageError) {
            logger.warn("SlidingSync: could not keep that sliding sync failed", storageError);
        }
        for (const listener of this.unusableListeners) listener();
    }

    /**
     * Whether sliding sync failed on a client's server lately, though offered, so regular sync is used for a while.
     * @param client - The client.
     */
    public isUnusable(client: MatrixClient): boolean {
        try {
            const until = Number(localStorage.getItem(unusableKey(client)));
            if (until > Date.now()) return true;
            localStorage.removeItem(unusableKey(client));
        } catch {
            // Nothing kept, so nothing failed.
        }
        return false;
    }

    /**
     * Be told when sliding sync turns out to fail on the server, though offered.
     * @param listener - Called each time.
     * @returns A function that stops telling it.
     */
    public onUnusable(listener: () => void): () => void {
        this.unusableListeners.add(listener);
        return () => this.unusableListeners.delete(listener);
    }

    /**
     * What a client's server last said, on this device, about offering sliding sync.
     * @param client - The client.
     * @returns Whether it did, or undefined when it has not been asked from here yet.
     */
    public knownServerSupport(client: MatrixClient): boolean | undefined {
        try {
            const known = localStorage.getItem(supportKey(client));
            return known === null ? undefined : known === "true";
        } catch {
            return undefined;
        }
    }

    /**
     * Check whether our homeserver has sliding sync support, that the endpoint is up, and
     * is a sliding sync endpoint.
     *
     * Sets static member `SlidingSyncController.serverSupportsSlidingSync`
     * @param client The MatrixClient to use
     */
    public async checkSupport(client: MatrixClient): Promise<void> {
        if (await this.nativeSlidingSyncSupport(client)) {
            SlidingSyncManager.serverSupportsSlidingSync = true;
            return;
        }
        SlidingSyncManager.serverSupportsSlidingSync = false;
    }
}

// For debugging in the console, like the client peg: the connection, its saved data and its counts.
window.mxSlidingSyncManager = SlidingSyncManager.instance;
