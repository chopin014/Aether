import {
    EventType,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomStateEvent,
    RoomStickyEventsEvent,
    type StickyMatrixEvent,
} from "matrix-js-sdk/src/matrix";
import { DEFAULT_EXPIRE_DURATION } from "matrix-js-sdk/src/matrixrtc";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { SlidingSyncManager } from "../SlidingSyncManager";
import {
    DEMAND_LINGER_MS,
    MAX_SELECTORS_PER_DEMAND,
    RoomStateUnavailableError,
} from "../sliding-sync/RoomStateDemands";

const logger = rootLogger.getChild("CallMemberLoader");

/** How long to wait for the server to send the members asked for. */
const MEMBER_FETCH_TIMEOUT_MS = 10_000;

/** How many times a person's membership is asked for before the call stops waiting for it. */
const MEMBER_FETCH_TRIES = 3;

/** How long to wait before asking again after the first, second, … failed fetch. */
const RETRY_DELAYS_MS = [2_000, 8_000];

/** How often to look again while other readers fill the room's state. */
const CAPACITY_RETRY_MS = 2_000;

/**
 * How long to wait for other readers to let go of the room's state before giving up. Released state stays asked for
 * a while, so this outlasts that.
 */
const CAPACITY_WAIT_LIMIT_MS = DEMAND_LINGER_MS + 5_000;

/** How long after giving up on someone a change to the call may ask for them again. */
export const RETRY_AFTER_GIVING_UP_MS = 60_000;

/**
 * The people with a live call membership in a room whose membership of the room itself is not loaded here.
 *
 * Sliding sync sends a listed room only the members who sent its latest events, and a call membership only counts
 * once its sender is known to be in the room. Someone who has sat in a voice channel for a while, while others
 * spoke or joined after them, is therefore left out of the call until their membership arrives. Memberships that
 * ended or expired are not counted: they show nobody.
 *
 * @param room - The room the call is in.
 * @param now - The current time, in milliseconds since the epoch.
 * @returns Their user IDs, each once.
 */
export function callMembersWithoutRoomMembership(room: Room, now = Date.now()): string[] {
    const senders = new Set<string>();
    const consider = (event: MatrixEvent): void => {
        const sender = event.getSender();
        if (sender && !room.getMember(sender)) senders.add(sender);
    };
    for (const event of room.currentState.getStateEvents(EventType.GroupCallMemberPrefix)) {
        const content = event.getContent();
        // A left membership is empty; a live one names its application, as the SDK requires.
        if (typeof content.application !== "string") continue;
        const created = typeof content.created_ts === "number" ? content.created_ts : event.getTs();
        const expires = typeof content.expires === "number" ? content.expires : DEFAULT_EXPIRE_DURATION;
        if (created + expires > now) consider(event);
    }
    // Sticky memberships (MSC4354) leave the room's sticky events when they expire.
    for (const event of room._unstable_getStickyEvents()) {
        if (event.getType() === EventType.RTCMembership && Object.keys(event.getContent()).length > 0) consider(event);
    }
    return [...senders];
}

/**
 * Fetches the room membership of the people in a room's call whose membership the client has not loaded, see
 * {@link callMembersWithoutRoomMembership}, so that everyone in the call is shown, not only those who spoke last.
 * It looks again whenever the room's call memberships change; call {@link check} once to start.
 *
 * Someone whose membership the server sent, or who it confirmed is not in the room, is not asked for again. A fetch
 * that failed, such as one that timed out or was cut short by a new connection, is tried again a few times, while the
 * call stays loading. Once those tries give up, the call stops loading and shows who is known; the people still
 * missing are asked for again when the call's memberships next change, at most once a minute.
 */
export class CallMemberLoader {
    /** People still to fetch, in the order they were found. */
    private readonly queued = new Set<string>();
    /** People in the batch being fetched. */
    private readonly fetching = new Set<string>();
    /** Failed fetches of each person still to fetch, since they were last queued. */
    private readonly failures = new Map<string, number>();
    /** People whose membership the server sent, or who it confirmed are not in the room: never asked for again. */
    private readonly fetched = new Set<string>();
    /** People whose fetches gave up, with when they did, so they are asked for again only after a while. */
    private readonly gaveUp = new Map<string, number>();
    private retryTimer?: ReturnType<typeof setTimeout>;
    /** How long the queued people have waited, so far, for other readers to make room. */
    private capacityWaitedMs = 0;
    /** {@link loading} as last reported. */
    private reportedLoading = false;
    private disposed = false;

    /**
     * @param client - The client the room belongs to.
     * @param room - The room the call is in.
     * @param settle - Called once fetched members have been read into the call's memberships, before
     *     {@link loading} turns false, so the people appear as loading ends.
     * @param onLoadingChange - Called each time {@link loading} changes.
     */
    public constructor(
        private readonly client: MatrixClient,
        private readonly room: Room,
        private readonly settle: () => Promise<void>,
        private readonly onLoadingChange: () => void,
    ) {
        room.on(RoomStateEvent.Events, this.onRoomState);
        room.on(RoomStickyEventsEvent.Update, this.onStickyEvents);
    }

    /**
     * Whether members of the call are being fetched, or will be tried again: until then, some people in it may be
     * missing. It turns false once every fetch succeeded or gave up.
     */
    public get loading(): boolean {
        return this.queued.size > 0 || this.fetching.size > 0;
    }

    public dispose(): void {
        this.disposed = true;
        if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        this.room.off(RoomStateEvent.Events, this.onRoomState);
        this.room.off(RoomStickyEventsEvent.Update, this.onStickyEvents);
    }

    private readonly onRoomState = (event: MatrixEvent): void => {
        if (event.getType() === EventType.GroupCallMemberPrefix) this.check();
    };

    private readonly onStickyEvents = (
        added: StickyMatrixEvent[],
        updated: { current: StickyMatrixEvent; previous: StickyMatrixEvent }[],
    ): void => {
        // Only new or updated memberships can name someone new: one that ended names nobody.
        const changed = [...added, ...updated.map(({ current }) => current)];
        if (changed.some((event) => event.getType() === EventType.RTCMembership)) this.check();
    };

    /** Ask for the members the call is missing. */
    public check(): void {
        if (this.disposed) return;
        // Without sliding sync, members are loaded by the room as it is used: there is nothing to ask for here.
        if (!SlidingSyncManager.instance.isActiveFor(this.client)) return;
        const now = Date.now();
        for (const userId of callMembersWithoutRoomMembership(this.room, now)) {
            if (this.fetched.has(userId) || this.queued.has(userId) || this.fetching.has(userId)) continue;
            const gaveUpAt = this.gaveUp.get(userId);
            if (gaveUpAt !== undefined && now - gaveUpAt < RETRY_AFTER_GIVING_UP_MS) continue;
            this.gaveUp.delete(userId);
            this.queued.add(userId);
        }
        this.reportLoading();
        this.fetchNext();
    }

    /**
     * Fetch the next batch of queued people, one batch at a time: each stays asked for a while after it is let go,
     * and the room may only have so many selectors asked for at once.
     */
    private fetchNext(): void {
        if (this.disposed || this.fetching.size > 0 || this.retryTimer !== undefined) return;
        const manager = SlidingSyncManager.instance;
        if (!manager.isActiveFor(this.client)) {
            this.stopLoading([...this.queued]);
            return;
        }
        // People whose membership arrived some other way, or who left the call, need no fetching.
        const missing = new Set(callMembersWithoutRoomMembership(this.room));
        const stale = [...this.queued].filter((userId) => !missing.has(userId));
        if (stale.length > 0) this.stopLoading(stale);
        if (this.queued.size === 0) return;
        const room = Math.min(MAX_SELECTORS_PER_DEMAND, manager.demandedSelectorsLeft(this.room.roomId));
        if (room <= 0) {
            // Other readers of the room fill it, often only with state kept for a while after it was let go. Waiting
            // for it is not a failed fetch, so it does not use up anyone's tries, but it does not wait forever either.
            if (this.capacityWaitedMs < CAPACITY_WAIT_LIMIT_MS) {
                this.capacityWaitedMs += CAPACITY_RETRY_MS;
                this.retryLater(CAPACITY_RETRY_MS);
            } else {
                this.capacityWaitedMs = 0;
                this.giveUp([...this.queued]);
            }
            return;
        }
        this.capacityWaitedMs = 0;
        const batch = [...this.queued].slice(0, room);
        for (const userId of batch) {
            this.queued.delete(userId);
            this.fetching.add(userId);
        }
        void this.fetch(manager, batch);
    }

    private async fetch(manager: SlidingSyncManager, userIds: string[]): Promise<void> {
        const demand = manager.demandRoomState(
            this.room.roomId,
            userIds.map((userId) => ({ type: EventType.RoomMember, stateKey: userId })),
            "read",
        );
        let answered = true;
        try {
            await demand.whenReady(MEMBER_FETCH_TIMEOUT_MS);
        } catch (error) {
            // A server that does not serve the room has no members to send: that is an answer too.
            answered = error instanceof RoomStateUnavailableError && error.reason === "absent";
            if (!answered) logger.debug(`Could not fetch call members of ${this.room.roomId}`, error);
        } finally {
            demand.release();
        }
        if (this.disposed) return;
        if (answered) {
            await this.settle().catch((error) => logger.warn("Could not read the call's members", error));
            if (this.disposed) return;
            for (const userId of userIds) {
                this.fetching.delete(userId);
                this.fetched.add(userId);
                this.failures.delete(userId);
            }
        } else {
            for (const userId of userIds) this.fetching.delete(userId);
            this.failed(userIds);
        }
        this.reportLoading();
        this.fetchNext();
    }

    /** Queue people whose fetch failed to be tried again after a pause, or give up on them after enough tries. */
    private failed(userIds: string[]): void {
        let tries = 0;
        const givingUp: string[] = [];
        for (const userId of userIds) {
            const failures = (this.failures.get(userId) ?? 0) + 1;
            tries = Math.max(tries, failures);
            if (failures >= MEMBER_FETCH_TRIES) {
                givingUp.push(userId);
            } else {
                this.failures.set(userId, failures);
                this.queued.add(userId);
            }
        }
        if (givingUp.length > 0) this.giveUp(givingUp);
        if (!userIds.some((userId) => this.queued.has(userId))) return;
        this.retryLater(RETRY_DELAYS_MS[Math.min(tries, RETRY_DELAYS_MS.length) - 1]);
    }

    /** Stop fetching some people for now; a later change to the call may ask for them again after a while. */
    private giveUp(userIds: string[]): void {
        logger.warn(`Gave up fetching ${userIds.length} call members of ${this.room.roomId}`);
        const now = Date.now();
        for (const userId of userIds) this.gaveUp.set(userId, now);
        this.stopLoading(userIds);
    }

    /** Fetch the next batch after a pause. */
    private retryLater(delayMs: number): void {
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            this.fetchNext();
        }, delayMs);
    }

    /** Stop fetching some queued people, and say so if nobody is left to fetch. */
    private stopLoading(userIds: string[]): void {
        for (const userId of userIds) {
            this.queued.delete(userId);
            this.failures.delete(userId);
        }
        this.reportLoading();
    }

    private reportLoading(): void {
        if (this.disposed || this.loading === this.reportedLoading) return;
        this.reportedLoading = this.loading;
        this.onLoadingChange();
    }
}
