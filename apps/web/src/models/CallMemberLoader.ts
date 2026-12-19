import { EventType, type MatrixClient, type MatrixEvent, type Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { DEFAULT_EXPIRE_DURATION } from "matrix-js-sdk/src/matrixrtc";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { SlidingSyncManager } from "../SlidingSyncManager";
import { MAX_SELECTORS_PER_DEMAND } from "../sliding-sync/RoomStateDemands";

const logger = rootLogger.getChild("CallMemberLoader");

/** How long to wait for the server to send the members asked for. */
const MEMBER_FETCH_TIMEOUT_MS = 10_000;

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
 * Each person is asked for once. It looks again whenever the room's call memberships change; call {@link check} once
 * to start.
 */
export class CallMemberLoader {
    /** People still to fetch, in the order they were found. */
    private readonly queued = new Set<string>();
    /** People in the batch being fetched. */
    private readonly fetching = new Set<string>();
    /** People whose membership was asked for, so that someone who turns out not to be in the room is not asked again. */
    private readonly asked = new Set<string>();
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
    }

    /** Whether members of the call are being fetched: until then, some people in it may be missing. */
    public get loading(): boolean {
        return this.queued.size > 0 || this.fetching.size > 0;
    }

    public dispose(): void {
        this.disposed = true;
        this.room.off(RoomStateEvent.Events, this.onRoomState);
    }

    private readonly onRoomState = (event: MatrixEvent): void => {
        if (event.getType() === EventType.GroupCallMemberPrefix) this.check();
    };

    /** Ask for the members the call is missing. */
    public check(): void {
        if (this.disposed) return;
        // Without sliding sync, members are loaded by the room as it is used: there is nothing to ask for here.
        if (!SlidingSyncManager.instance.isActiveFor(this.client)) return;
        for (const userId of callMembersWithoutRoomMembership(this.room)) {
            if (this.asked.has(userId)) continue;
            this.asked.add(userId);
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
        if (this.disposed || this.fetching.size > 0) return;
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
            // Other readers of the room fill it: shown as they are, as after a failed fetch.
            this.stopLoading([...this.queued]);
            return;
        }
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
        try {
            await demand.whenReady(MEMBER_FETCH_TIMEOUT_MS);
        } catch (error) {
            // Shown as they are: the call still lists everyone whose membership is known.
            logger.debug(`Could not fetch call members of ${this.room.roomId}`, error);
        } finally {
            demand.release();
        }
        if (this.disposed) return;
        await this.settle().catch((error) => logger.warn("Could not read the call's members", error));
        if (this.disposed) return;
        for (const userId of userIds) this.fetching.delete(userId);
        this.reportLoading();
        this.fetchNext();
    }

    /** Stop fetching some queued people, and say so if nobody is left to fetch. */
    private stopLoading(userIds: string[]): void {
        for (const userId of userIds) this.queued.delete(userId);
        this.reportLoading();
    }

    private reportLoading(): void {
        if (this.disposed || this.loading === this.reportedLoading) return;
        this.reportedLoading = this.loading;
        this.onLoadingChange();
    }
}
