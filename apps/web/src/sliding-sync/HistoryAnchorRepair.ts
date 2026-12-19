import {
    Direction,
    EventTimeline,
    EventType,
    type MatrixClient,
    type TimelineHistoryRepair,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

/**
 * Finds the history token a resumed connection's restored main timelines lost when their saved timeline was trimmed.
 * Each room's anchor is the oldest saved event, captured when the saved rows were adopted. Only a main timeline that
 * still starts at that event, with no token or older timeline before it, can be repaired. The token comes from
 * `/context` on the anchor and is given to the timeline, which then reads history as usual.
 */
export class HistoryAnchorRepair implements TimelineHistoryRepair {
    private readonly anchors: Map<string, string>;
    // The restored timeline each room's anchor belongs to, bound the first time it qualifies.
    private readonly bound = new Map<string, EventTimeline>();
    // One request per timeline at a time.
    private readonly repairing = new Map<EventTimeline, Promise<void>>();

    /**
     * @param client - The client whose restored timelines are repaired.
     * @param anchors - Each room's anchor event, by room.
     * @param isCurrent - Whether the resumed connection the anchors were saved with is still the one running.
     */
    public constructor(
        private readonly client: MatrixClient,
        anchors: ReadonlyMap<string, string>,
        private readonly isCurrent: () => boolean,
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
        // Rejects on failure, so a later back-page tries again: a lost token is never shown as the start of history.
        const token = await this.client.getBackwardsTokenBefore(roomId, anchor);
        // The timeline may have changed meanwhile, such as by a reset, or found its token another way.
        if (!this.canRepair(timeline)) return;
        timeline.setPaginationToken(token, Direction.Backward);
        this.anchors.delete(roomId);
        this.bound.delete(roomId);
    }
}
