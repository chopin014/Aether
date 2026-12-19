import {
    ClientEvent,
    EventType,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomStateEvent,
} from "matrix-js-sdk/src/matrix";

import { MAX_SELECTORS_PER_DEMAND, type RoomStateDemand } from "../../sliding-sync/RoomStateDemands";
import { ROOM_STATE_READ_TIMEOUT_MS, SlidingSyncManager } from "../../SlidingSyncManager";

/** Fallback call membership lifetime when `expires` is omitted, matching matrix-js-sdk's DEFAULT_EXPIRE_DURATION (4h). */
const DEFAULT_CALL_MEMBERSHIP_EXPIRY_MS = 4 * 60 * 60 * 1000;

/** Sliding sync methods needed by {@link CallMemberResolver}. */
export interface CallMemberResolverSync {
    isActiveFor(client: MatrixClient | null | undefined): boolean;
    demandRoomState(
        roomId: string,
        selectors: readonly { type: string; stateKey?: string }[],
        kind?: "live" | "read",
    ): RoomStateDemand;
}

interface MissingCallMember {
    userId: string;
    eventId: string;
    expiresAt?: number;
}

interface RoomResolutionState {
    /** Senders currently being fetched, sorted by userId. */
    requestedSenders: Map<string, string>;
    demands: RoomStateDemand[];
    pending: boolean;
    /** Generation counter so stale async completions from superseded requests are ignored. */
    generation: number;
    expiryTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Collects active, non-expired call membership senders in a room whose `m.room.member` event is not
 * yet loaded in room state (common under sliding sync `$LAZY`, which only includes timeline senders).
 */
function findMissingCallMembers(room: Room, now: number): MissingCallMember[] {
    const byUser = new Map<string, MissingCallMember>();
    const consider = (event: MatrixEvent, sticky: boolean): void => {
        const sender = event.getSender();
        if (!sender || room.getMember(sender) !== null) return;
        const content = event.getContent() as Record<string, unknown> | undefined;
        if (!content) return;
        const keys = Object.keys(content).filter((key) => key !== "msc4354_sticky_key");
        if (keys.length === 0) return;

        let expiresAt: number | undefined;
        if (sticky) {
            const appType = (content.application as { type?: unknown } | undefined)?.type;
            const slotId = content.slot_id;
            if (appType !== "m.call" && !(typeof slotId === "string" && slotId.startsWith("m.call#"))) return;
            const stickyExpiry = event.unstableStickyExpiresAt;
            if (typeof stickyExpiry === "number") {
                if (stickyExpiry <= now) return;
                expiresAt = stickyExpiry;
            }
        } else {
            if (keys.length <= 1 || content.application !== "m.call") return;
            const created = typeof content.created_ts === "number" ? content.created_ts : event.getTs();
            const expires = typeof content.expires === "number" ? content.expires : DEFAULT_CALL_MEMBERSHIP_EXPIRY_MS;
            expiresAt = created + expires;
            if (created <= 0 || expiresAt <= now) return;
        }

        const eventId = event.getId() ?? `${sender}:${event.getTs()}`;
        const existing = byUser.get(sender);
        if (!existing) {
            byUser.set(sender, { userId: sender, eventId, expiresAt });
            return;
        }
        // Keep the latest expiry and combine event IDs so a refreshed event triggers re-checking if needed.
        if (expiresAt !== undefined && (existing.expiresAt === undefined || expiresAt > existing.expiresAt)) {
            existing.expiresAt = expiresAt;
        }
        if (!existing.eventId.includes(eventId)) {
            existing.eventId = `${existing.eventId}|${eventId}`;
        }
    };

    for (const event of room.currentState.getStateEvents(EventType.GroupCallMemberPrefix)) {
        consider(event, false);
    }
    for (const event of room._unstable_getStickyEvents?.() ?? []) {
        if (event.getType() === EventType.RTCMembership) consider(event, true);
    }

    return [...byUser.values()].sort((a, b) => a.userId.localeCompare(b.userId));
}

/**
 * Resolves missing `m.room.member` state events for active MatrixRTC call participants.
 *
 * Under sliding sync with `$LAZY` member loading, the server only returns `m.room.member` for senders
 * of events in the room's `timeline`, never for senders of `required_state` events such as
 * `org.matrix.msc3401.call.member`. `MatrixRTCSession` ignores any call participant without a joined
 * `m.room.member` event, leaving participants invisible until someone opens the room. This resolver
 * asks sliding sync only for the specific missing `[m.room.member, userId]` entries (never `*`), and
 * falls back to `room.loadMembersIfNeeded()` under regular sync.
 */
export class CallMemberResolver {
    private static _instance?: CallMemberResolver;

    /** Shared singleton used across the app. */
    public static get instance(): CallMemberResolver {
        if (!this._instance) {
            this._instance = new CallMemberResolver();
        }
        return this._instance;
    }

    private client?: MatrixClient;
    private onRoomResolved?: (room: Room) => void;
    private readonly entries = new Map<string, RoomResolutionState>();
    /** Senders already requested and still missing for a given room + eventId fingerprint, preventing request loops. */
    private readonly settledSenders = new Map<string, Map<string, string>>();
    private readonly regularLoads = new Set<string>();
    private readonly listeners = new Map<string, Set<() => void>>();

    /**
     * Create a resolver.
     * @param slidingSync - Sliding sync coordinator used to demand individual `m.room.member` state keys.
     * @param timeoutMs - Maximum wait before giving up on a missing-member demand.
     */
    public constructor(
        private readonly slidingSync: CallMemberResolverSync = SlidingSyncManager.instance,
        private readonly timeoutMs = ROOM_STATE_READ_TIMEOUT_MS,
    ) {}

    /**
     * Attach to a Matrix client and begin resolving missing call-participant member events across its rooms.
     * @param client - The active Matrix client.
     * @param onRoomResolved - Optional callback invoked once a room's missing call members finish resolving and its
     *     MatrixRTC session has recalculated.
     */
    public start(client: MatrixClient, onRoomResolved?: (room: Room) => void): void {
        this.stop();
        this.client = client;
        this.onRoomResolved = onRoomResolved;

        client.on(ClientEvent.Room, this.onRoom);
        client.on(RoomStateEvent.Events, this.onRoomStateEvent);
        client.on(ClientEvent.Event, this.onClientEvent);

        for (const room of client.getRooms()) {
            this.inspectRoom(room);
        }
    }

    /** Detach from the current client, release all state demands, and clear pending timers. */
    public stop(): void {
        if (this.client) {
            this.client.off(ClientEvent.Room, this.onRoom);
            this.client.off(RoomStateEvent.Events, this.onRoomStateEvent);
            this.client.off(ClientEvent.Event, this.onClientEvent);
            this.client = undefined;
        }
        this.onRoomResolved = undefined;
        const pendingRooms: string[] = [];
        for (const [roomId, entry] of this.entries) {
            if (entry.pending) pendingRooms.push(roomId);
            this.disposeEntry(entry);
        }
        this.entries.clear();
        this.settledSenders.clear();
        this.regularLoads.clear();
        for (const roomId of pendingRooms) this.notify(roomId);
    }

    /**
     * Whether this resolver is still fetching missing `m.room.member` state (or awaiting MatrixRTC
     * recalculation after it arrived) for active call participants in `roomId`.
     * @param roomId - The room to check.
     */
    public hasUnresolvedMembers(roomId: string): boolean {
        return this.entries.get(roomId)?.pending === true;
    }

    /**
     * Subscribe to changes in {@link hasUnresolvedMembers} for a room.
     * @param roomId - The room to watch.
     * @param listener - Called when resolution starts or finishes for the room.
     * @returns Unsubscribe function.
     */
    public onChange(roomId: string, listener: () => void): () => void {
        let set = this.listeners.get(roomId);
        if (!set) {
            set = new Set();
            this.listeners.set(roomId, set);
        }
        set.add(listener);
        return () => {
            const current = this.listeners.get(roomId);
            if (!current) return;
            current.delete(listener);
            if (current.size === 0) this.listeners.delete(roomId);
        };
    }

    private readonly onRoom = (room: Room): void => {
        this.inspectRoom(room);
    };

    private readonly onRoomStateEvent = (event: MatrixEvent): void => {
        const type = event.getType();
        if (type !== EventType.GroupCallMemberPrefix && type !== EventType.RoomMember) return;
        const roomId = event.getRoomId();
        if (!roomId || !this.client) return;
        const room = this.client.getRoom(roomId);
        if (!room) return;
        if (type === EventType.RoomMember) {
            // Only re-inspect on member arrival when this room actually has an active resolution in flight.
            if (!this.entries.has(roomId)) return;
            const userId = event.getStateKey();
            if (userId) this.settledSenders.get(roomId)?.delete(userId);
        }
        this.inspectRoom(room);
    };

    private readonly onClientEvent = (event: MatrixEvent): void => {
        if (!event.unstableStickyExpiresAt || event.getType() !== EventType.RTCMembership) return;
        const roomId = event.getRoomId();
        if (!roomId || !this.client) return;
        const room = this.client.getRoom(roomId);
        if (room) this.inspectRoom(room);
    };

    private inspectRoom(room: Room): void {
        const client = this.client;
        if (!client) return;

        const now = Date.now();
        const settled = this.settledSenders.get(room.roomId);
        const missing = findMissingCallMembers(room, now).filter(
            (candidate) => settled?.get(candidate.userId) !== candidate.eventId,
        );

        const existing = this.entries.get(room.roomId);
        if (missing.length === 0) {
            if (!existing) return;
            const hadPending = existing.pending;
            const entryGeneration = ++existing.generation;
            this.releaseDemands(existing);
            if (existing.expiryTimer !== undefined) {
                clearTimeout(existing.expiryTimer);
                existing.expiryTimer = undefined;
            }
            if (hadPending) {
                // Keep pending true until MatrixRTCSession finishes processing the newly arrived member events,
                // so views do not flash an empty confirmed call for a microtask between state apply and session emit.
                void this.finalizeResolution(client, room, existing, entryGeneration);
            } else {
                this.entries.delete(room.roomId);
            }
            return;
        }

        // Keep the existing in-flight request when every remaining missing sender is already covered by it,
        // so applying member events one by one in a single sync batch does not churn demands mid-apply.
        if (
            existing &&
            existing.pending &&
            missing.every((m) => existing.requestedSenders.get(m.userId) === m.eventId)
        ) {
            return;
        }

        const entry: RoomResolutionState = existing ?? {
            requestedSenders: new Map(),
            demands: [],
            pending: false,
            generation: 0,
        };
        const wasPending = entry.pending;
        this.releaseDemands(entry);
        if (entry.expiryTimer !== undefined) {
            clearTimeout(entry.expiryTimer);
            entry.expiryTimer = undefined;
        }
        entry.generation += 1;
        const generation = entry.generation;
        entry.requestedSenders = new Map(missing.map((m) => [m.userId, m.eventId]));
        this.entries.set(room.roomId, entry);

        // Re-check if the soonest unresolved membership expires while waiting.
        let soonestExpiryMs: number | undefined;
        for (const item of missing) {
            if (item.expiresAt === undefined) continue;
            const delta = Math.max(0, item.expiresAt - now);
            if (soonestExpiryMs === undefined || delta < soonestExpiryMs) soonestExpiryMs = delta;
        }
        if (soonestExpiryMs !== undefined) {
            entry.expiryTimer = setTimeout(() => {
                entry.expiryTimer = undefined;
                if (this.client === client) this.inspectRoom(room);
            }, soonestExpiryMs + 50);
        }

        if (this.slidingSync.isActiveFor(client)) {
            const demands: RoomStateDemand[] = [];
            for (let i = 0; i < missing.length; i += MAX_SELECTORS_PER_DEMAND) {
                const chunk = missing.slice(i, i + MAX_SELECTORS_PER_DEMAND);
                demands.push(
                    this.slidingSync.demandRoomState(
                        room.roomId,
                        chunk.map((item) => ({ type: EventType.RoomMember, stateKey: item.userId })),
                        "live",
                    ),
                );
            }
            entry.demands = demands;
            if (demands.every((demand) => demand.isReady())) {
                this.markUnresolvedSettled(room, entry);
                this.releaseDemands(entry);
                if (wasPending) {
                    void this.finalizeResolution(client, room, entry, generation);
                } else {
                    this.entries.delete(room.roomId);
                }
                return;
            }
            entry.pending = true;
            if (!wasPending) this.notify(room.roomId);

            void Promise.allSettled(demands.map((demand) => demand.whenReady(this.timeoutMs))).then(() => {
                if (
                    this.client !== client ||
                    this.entries.get(room.roomId) !== entry ||
                    entry.generation !== generation
                ) {
                    return;
                }
                this.markUnresolvedSettled(room, entry);
                this.releaseDemands(entry);
                void this.finalizeResolution(client, room, entry, generation);
            });
            return;
        }

        // Regular sync: load full room members once per room to hydrate lazy-loaded call participants.
        if (this.regularLoads.has(room.roomId)) {
            entry.pending = true;
            if (!wasPending) this.notify(room.roomId);
            return;
        }
        this.regularLoads.add(room.roomId);
        entry.pending = true;
        if (!wasPending) this.notify(room.roomId);
        void room
            .loadMembersIfNeeded()
            .catch(() => undefined)
            .finally(() => {
                this.regularLoads.delete(room.roomId);
                if (
                    this.client !== client ||
                    this.entries.get(room.roomId) !== entry ||
                    entry.generation !== generation
                ) {
                    return;
                }
                this.markUnresolvedSettled(room, entry);
                void this.finalizeResolution(client, room, entry, generation);
            });
    }

    private async finalizeResolution(
        client: MatrixClient,
        room: Room,
        entry: RoomResolutionState,
        generation: number,
    ): Promise<void> {
        try {
            const session = client.matrixRTC?.getRoomSession(room);
            await session?.ensureRecalculateSessionMembers();
        } catch {
            // Session recalculation errors should not leave the room stuck in a pending state.
        }
        if (this.client !== client || this.entries.get(room.roomId) !== entry || entry.generation !== generation) {
            return;
        }
        entry.pending = false;
        this.disposeEntry(entry);
        this.entries.delete(room.roomId);
        this.onRoomResolved?.(room);
        this.notify(room.roomId);
    }

    private markUnresolvedSettled(room: Room, entry: RoomResolutionState): void {
        let map = this.settledSenders.get(room.roomId);
        for (const [userId, eventId] of entry.requestedSenders) {
            if (room.getMember(userId) !== null) continue;
            if (!map) {
                map = new Map();
                this.settledSenders.set(room.roomId, map);
            }
            map.set(userId, eventId);
        }
    }

    private releaseDemands(entry: RoomResolutionState): void {
        for (const demand of entry.demands) demand.release();
        entry.demands = [];
    }

    private disposeEntry(entry: RoomResolutionState): void {
        this.releaseDemands(entry);
        if (entry.expiryTimer !== undefined) {
            clearTimeout(entry.expiryTimer);
            entry.expiryTimer = undefined;
        }
    }

    private notify(roomId: string): void {
        const listeners = this.listeners.get(roomId);
        if (!listeners) return;
        for (const listener of listeners) listener();
    }
}
