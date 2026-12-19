import {
    Direction,
    EventTimeline,
    EventType,
    type MatrixClient,
    type TimelineHistoryRepair,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

/** Whether `/context` failed for good, such as for an event that is gone or a room the user can no longer see. */
function isPermanent(error: unknown): boolean {
    const status = (error as { httpStatus?: number } | null)?.httpStatus;
    return status === 403 || status === 404;
}

/**
 * Finds the history token a resumed connection's restored main timelines lost when their saved timeline was trimmed.
 * Each room's anchor is the oldest saved event, captured when the saved rows were adopted. Only a main timeline that
 * still starts at that event, with no token or older timeline before it, can be repaired. The token comes from
 * `/context` on the anchor and is given to the timeline, which then reads history as usual.
 *
 * When the server will not serve the anchor at all, the room's membership is checked instead: a room the user left is
 * dropped, and a room still joined has its live timeline built afresh once, from its latest event.
 */
export class HistoryAnchorRepair implements TimelineHistoryRepair {
    private readonly anchors: Map<string, string>;
    // The restored timeline each room's anchor belongs to, bound the first time it qualifies.
    private readonly bound = new Map<string, EventTimeline>();
    // One request per timeline at a time.
    private readonly repairing = new Map<EventTimeline, Promise<void>>();
    // Rooms whose anchor the server refused for good: their membership is checked rather than asking again.
    private readonly refused = new Set<string>();

    /**
     * @param client - The client whose restored timelines are repaired.
     * @param anchors - Each room's anchor event, by room.
     * @param isCurrent - Whether the resumed connection the anchors were saved with is still the one running.
     * @param onLeft - Drops a saved room the server says the user is no longer in.
     */
    public constructor(
        private readonly client: MatrixClient,
        anchors: ReadonlyMap<string, string>,
        private readonly isCurrent: () => boolean,
        private readonly onLeft: (roomId: string) => void,
    ) {
        this.anchors = new Map(anchors);
    }

    public canRepair(timeline: EventTimeline): boolean {
        const roomId = timeline.getRoomId();
        const anchor = roomId ? this.anchors.get(roomId) : undefined;
        if (!roomId || !anchor || !this.isCurrent()) return false;
        const room = this.client.getRoom(roomId);
        // Only the room's main timeline: threads and other timeline sets keep their own history.
        if (!room || timeline.getTimelineSet() !== room.getUnfilteredTimelineSet()) return false;
        if (room.getMyMembership() !== KnownMembership.Join) return false;
        const bound = this.bound.get(roomId);
        if (bound && bound !== timeline) return false;
        if (timeline.getPaginationToken(Direction.Backward)) return false;
        if (timeline.getNeighbouringTimeline(EventTimeline.BACKWARDS)) return false;
        const front = timeline.getEvents()[0];
        // An empty timeline, or one that starts at the room's creation, has no history to find.
        if (!front || front.getId() !== anchor || front.getType() === EventType.RoomCreate) return false;
        this.bound.set(roomId, timeline);
        return true;
    }

    public repair(timeline: EventTimeline): Promise<void> {
        const pending = this.repairing.get(timeline);
        if (pending) return pending;
        const repairing = this.find(timeline).finally(() => this.repairing.delete(timeline));
        this.repairing.set(timeline, repairing);
        return repairing;
    }

    private async find(timeline: EventTimeline): Promise<void> {
        if (!this.canRepair(timeline)) return;
        const roomId = timeline.getRoomId()!;
        const anchor = this.anchors.get(roomId)!;
        if (!this.refused.has(roomId)) {
            let token: string;
            try {
                token = await this.client.getBackwardsTokenBefore(roomId, anchor);
            } catch (error) {
                // Rejects on a failure worth trying again, so a later back-page does: a lost token is never shown as
                // the start of history.
                if (!isPermanent(error)) throw error;
                this.refused.add(roomId);
                return this.rebuild(roomId, timeline);
            }
            // The timeline may have changed meanwhile, such as by a reset, or found its token another way.
            if (!this.canRepair(timeline)) return;
            timeline.setPaginationToken(token, Direction.Backward);
            this.forget(roomId);
            return;
        }
        return this.rebuild(roomId, timeline);
    }

    /**
     * The server will not serve a room's anchor. A room the user left is dropped. A room still joined has its live
     * timeline built afresh, once: until that is done, its history stays unresolved rather than ending at the anchor.
     */
    private async rebuild(roomId: string, timeline: EventTimeline): Promise<void> {
        // Rejects when it cannot be asked, so a later back-page checks again, without asking `/context` again.
        const { joined_rooms: joined } = await this.client.getJoinedRooms();
        if (!this.canRepair(timeline)) return;
        try {
            if (!joined.includes(roomId)) {
                this.onLeft(roomId);
                return;
            }
            await this.client.getRoom(roomId)?.refreshLiveTimeline();
        } catch (error) {
            logger.warn("HistoryAnchorRepair: could not rebuild the timeline of", roomId, error);
        } finally {
            // Never tried again: the room's live timeline is no longer the restored one.
            this.forget(roomId);
        }
    }

    private forget(roomId: string): void {
        this.anchors.delete(roomId);
        this.bound.delete(roomId);
        this.refused.delete(roomId);
    }
}
