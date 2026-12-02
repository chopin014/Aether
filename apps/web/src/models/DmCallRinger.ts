/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    ClientEvent,
    EventType,
    KnownMembership,
    MatrixEventEvent,
    RelationType,
    RoomEvent,
    TypedEventEmitter,
    UnsupportedStickyEventsEndpointError,
    type MatrixClient,
    type MatrixEvent,
    type Room,
} from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import {
    MatrixRTCSessionEvent,
    type IRTCNotificationContent,
    type MatrixRTCSession,
    type RTCCallIntent,
} from "matrix-js-sdk/src/matrixrtc";

const logger = rootLogger.getChild("DmCallRinger");

/** How long a ring lasts before it counts as unanswered; the callee's ring stops at the same time. */
export const DM_RING_LIFETIME_MS = 90_000;

/** How long a declined or unanswered ring is reported before it is just someone not in the call. */
export const DM_RING_OUTCOME_SHOWN_MS = 6_000;

/**
 * How long someone with a membership in the call may go without a media connection, once ours is up, before they
 * count as not in the call. Joining takes a moment, so someone who only just joined gets longer than someone whose
 * membership is old: that one is most likely left over from an app that closed, crashed or lost its connection.
 */
export const DM_ABSENT_AFTER_MS = 6_000;
export const DM_ABSENT_AFTER_OLD_MS = 2_000;
/** A membership this old, without media, is likely left over. */
export const DM_OLD_MEMBERSHIP_MS = 15_000;

/** How many rings' declines are kept, see `DmCallRinger.onEvent`. */
const MAX_KEPT_DECLINES = 20;

/** Ring notifications are sticky (MSC4354) a little longer than they ring: see `MatrixRTCSession`. */
const STICKY_MARGIN_MS = 20_000;

/**
 * How a conversation call's ringing is going:
 * - `ringing`: the other people are being rung, from the moment the user asked to join;
 * - `decline`: everyone rung declined;
 * - `timeout`: nobody answered in time;
 * - `null`: nobody is being rung, because someone answered or was already in the call, or the user is not in it.
 */
export type DmRingState = "ringing" | "decline" | "timeout" | null;

export enum DmCallRingerEvent {
    State = "dm_call_ringer_state",
    Absent = "dm_call_ringer_absent",
}

type EventMap = {
    [DmCallRingerEvent.State]: (state: DmRingState) => void;
    [DmCallRingerEvent.Absent]: (absent: ReadonlySet<string>) => void;
};

/**
 * Rings the other people in a conversation when this device joins its call while none of them is in it, and
 * follows the ring until someone answers, everyone declines or it runs out.
 *
 * The ring is sent once this device's own membership for the join is in the call, because the ring refers to it.
 * Whether to ring is decided by who else is in the call, not by whether the call was empty: a leftover membership of
 * ours (from a quick hang up and call again) or of another of our devices does not stop the ring, and someone else
 * joining first (both calling at once) does.
 *
 * Without delayed events (as on matrix.org) a membership outlives an app that closed or lost its connection. Someone
 * whose membership never brings a media connection is taken as not in the call (see {@link absent}), and rung.
 */
export class DmCallRinger extends TypedEventEmitter<DmCallRingerEvent, EventMap> {
    private _state: DmRingState = null;
    private active = false;
    private intent: RTCCallIntent = "audio";
    /** Our membership events from before this join: they cannot be referred to by its ring. */
    private earlierOwnEvents = new Set<string>();
    /** Whether a ring is due as soon as our membership for this join is known. */
    private ringDue = false;
    private ringing = false;
    /** Counts ring attempts, and is moved on when the user leaves: a send that finishes for an old one is void. */
    private attempt = 0;
    /** The event ID of the ring going on now, once it is sent. Only a decline of this ring stops it. */
    private currentRing?: string;
    /** Recent declines by ring event ID, kept for a ring whose send has not finished when its decline arrives. */
    private readonly declines = new Map<string, Set<string>>();
    /** The callees of the latest ring: the people who were not in the call when it was sent. */
    private callees = new Set<string>();
    private timer?: ReturnType<typeof setTimeout>;
    private outcomeTimer?: ReturnType<typeof setTimeout>;
    private sending = false;
    /** Since when each person with a membership has had no media connection while ours was up. */
    private readonly waitingSince = new Map<string, number>();
    private _absent: ReadonlySet<string> = new Set();
    private absentTimer?: ReturnType<typeof setTimeout>;
    /** Whether this join has rung people found absent, so it does that once. */
    private rangAbsent = false;
    /** Whether someone else seemed to be in the call when the user joined, so nobody was rung. */
    private othersAtStart = false;
    /** The people seen with a media connection during this join: they really took part. */
    private readonly confirmed = new Set<string>();

    public constructor(
        private readonly client: MatrixClient,
        private readonly room: Room,
        private readonly session: MatrixRTCSession,
    ) {
        super();
        this.session.on(MatrixRTCSessionEvent.MembershipsChanged, this.onMemberships);
        this.room.on(RoomEvent.Timeline, this.onEvent);
        this.client.on(MatrixEventEvent.Decrypted, this.onEvent);
        this.client.on(ClientEvent.Event, this.onEvent);
    }

    /** How the ringing is going, see {@link DmRingState}. */
    public get state(): DmRingState {
        return this._state;
    }

    /** The people in the conversation other than the user: the ones a ring is for. */
    private get otherMembers(): string[] {
        const me = this.client.getUserId();
        return this.room
            .getMembers()
            .filter(
                (member) =>
                    member.userId !== me &&
                    (member.membership === KnownMembership.Join || member.membership === KnownMembership.Invite),
            )
            .map((member) => member.userId);
    }

    /**
     * The people with a membership in the call that has not brought a media connection, see
     * {@link DM_ABSENT_AFTER_MS}: they are shown as not in the call, and can be rung.
     */
    public get absent(): ReadonlySet<string> {
        return this._absent;
    }

    /** The other people in the call: with a membership, and not absent. */
    private othersInCall(): Set<string> {
        const me = this.client.getUserId();
        return new Set(
            this.session.memberships
                .map((m) => m.userId)
                .filter((userId) => userId !== me && !this._absent.has(userId)),
        );
    }

    /**
     * Who in the call has a membership but no media connection, and who has one, as the call engine sees it while
     * this device's media connection is up. Null while ours is not: nobody's media can be seen then, so nobody is
     * counted as missing it, and the wait starts over once ours is back.
     */
    public reportWaitingForMedia(
        waiting: ReadonlySet<string> | null,
        withMedia: ReadonlySet<string> = new Set(),
    ): void {
        if (waiting === null) {
            this.waitingSince.clear();
            clearTimeout(this.absentTimer);
            this.absentTimer = undefined;
            return;
        }
        for (const userId of withMedia) this.confirmed.add(userId);
        const now = Date.now();
        for (const userId of this.waitingSince.keys()) {
            if (!waiting.has(userId)) this.waitingSince.delete(userId);
        }
        for (const userId of waiting) {
            if (!this.waitingSince.has(userId)) this.waitingSince.set(userId, now);
        }
        this.updateAbsent();
    }

    private updateAbsent(): void {
        clearTimeout(this.absentTimer);
        this.absentTimer = undefined;
        const now = Date.now();
        const absent = new Set<string>();
        let next = Infinity;
        for (const [userId, since] of this.waitingSince) {
            const joinedAt = Math.max(
                0,
                ...this.session.memberships.filter((m) => m.userId === userId).map((m) => m.createdTs?.() ?? 0),
            );
            const after = now - joinedAt >= DM_OLD_MEMBERSHIP_MS ? DM_ABSENT_AFTER_OLD_MS : DM_ABSENT_AFTER_MS;
            if (now - since >= after) absent.add(userId);
            else next = Math.min(next, since + after - now);
        }
        if (next !== Infinity) this.absentTimer = setTimeout(() => this.updateAbsent(), next);
        const changed = absent.size !== this._absent.size || [...absent].some((userId) => !this._absent.has(userId));
        if (!changed) return;
        const newlyAbsent = [...absent].some((userId) => !this._absent.has(userId));
        this._absent = absent;
        this.emit(DmCallRingerEvent.Absent, absent);
        // Nobody is really here: ring them, once per join, unless they are being rung already.
        if (newlyAbsent && this.active && !this.rangAbsent && !this.ringing && !this.ringDue) {
            if (this.othersInCall().size === 0) {
                this.rangAbsent = true;
                this.ringAgain();
            }
        }
        this.onMemberships();
    }

    /**
     * The user asked to join the call on this device. Rings the others unless one of them is already in it.
     * @param intent Whether the user starts a voice or a video call, as the ring announces it.
     * @param ring Whether to ring anyone of its own accord: not when answering a ring, as the caller may have just
     *     hung up; they can still be rung with {@link ringAgain}.
     */
    public start(intent: RTCCallIntent, ring = true): void {
        if (this.active) return;
        this.active = true;
        this.intent = intent;
        this.currentRing = undefined;
        this.rangAbsent = false;
        this.confirmed.clear();
        const ownDevice = this.ownMemberships();
        this.earlierOwnEvents = new Set(ownDevice.map((m) => m.eventId).filter((id): id is string => !!id));
        this.othersAtStart = this.othersInCall().size > 0;
        // Answering rings nobody of its own accord this join, not even someone found absent.
        this.rangAbsent = !ring;
        if (!ring || this.othersAtStart || this.otherMembers.length === 0) {
            this.setState(null);
            return;
        }
        // Calling… shows from the click, while the membership is still on its way.
        this.ringDue = true;
        this.setState("ringing");
        // The ring is encrypted for the others: share the room key now rather than when it is sent.
        if (this.room.hasEncryptionStateEvent()) this.client.getCrypto()?.prepareToEncrypt(this.room);
        this.sendIfReady();
    }

    /** Ring the people who are not in the call again, such as after they declined or did not answer. */
    public ringAgain(): void {
        if (!this.active) return;
        const others = this.othersInCall();
        if (this.otherMembers.every((userId) => others.has(userId))) return;
        this.ringDue = true;
        this.setState("ringing");
        this.sendIfReady();
    }

    /** The user left the call or stopped joining it: stop ringing. */
    public stop(): void {
        if (!this.active) return;
        this.active = false;
        this.attempt++;
        this.currentRing = undefined;
        this.ringDue = false;
        this.ringing = false;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.waitingSince.clear();
        clearTimeout(this.absentTimer);
        this.absentTimer = undefined;
        if (this._absent.size > 0) {
            this._absent = new Set();
            this.emit(DmCallRingerEvent.Absent, this._absent);
        }
        this.setState(null);
    }

    public dispose(): void {
        this.stop();
        this.session.off(MatrixRTCSessionEvent.MembershipsChanged, this.onMemberships);
        this.room.off(RoomEvent.Timeline, this.onEvent);
        this.client.off(MatrixEventEvent.Decrypted, this.onEvent);
        this.client.off(ClientEvent.Event, this.onEvent);
        this.removeAllListeners();
    }

    private setState(state: DmRingState): void {
        clearTimeout(this.outcomeTimer);
        this.outcomeTimer = undefined;
        if (state === "decline" || state === "timeout") {
            this.outcomeTimer = setTimeout(() => this.setState(null), DM_RING_OUTCOME_SHOWN_MS);
        }
        if (this._state === state) return;
        this._state = state;
        this.emit(DmCallRingerEvent.State, state);
    }

    private ownMemberships(): MatrixRTCSession["memberships"] {
        const userId = this.client.getUserId();
        const deviceId = this.client.getDeviceId();
        return this.session.memberships.filter((m) => m.userId === userId && m.deviceId === deviceId);
    }

    /** The membership event of this join, once it is in the call. */
    private currentOwnEventId(): string | undefined {
        return this.ownMemberships()
            .map((m) => m.eventId)
            .find((id): id is string => !!id && !this.earlierOwnEvents.has(id));
    }

    private readonly onMemberships = (): void => {
        if (!this.active) return;
        const others = this.othersInCall();
        if (others.size > 0 && (this.ringDue || this.ringing || this._state !== null)) {
            // Someone answered, or both called at once and they got in first.
            this.ringDue = false;
            this.ringing = false;
            clearTimeout(this.timer);
            this.timer = undefined;
            this.setState(null);
            return;
        }
        // Someone seemed to be here when the user joined, but left before ever being heard: their membership was most
        // likely left over (their app has since come back and removed it). Ring them, as for someone absent.
        const heard = this.otherMembers.some((userId) => this.confirmed.has(userId));
        if (others.size === 0 && this.othersAtStart && !heard && !this.rangAbsent && !this.ringing && !this.ringDue) {
            this.rangAbsent = true;
            this.ringAgain();
            return;
        }
        this.sendIfReady();
    };

    private sendIfReady(): void {
        if (!this.active || !this.ringDue || this.sending) return;
        const membershipEventId = this.currentOwnEventId();
        if (!membershipEventId) return;
        this.ringDue = false;
        this.ringing = true;
        this.currentRing = undefined;
        this.callees = new Set(this.otherMembers);
        clearTimeout(this.timer);
        this.timer = setTimeout(this.onTimeout, DM_RING_LIFETIME_MS);
        void this.send(membershipEventId, ++this.attempt);
    }

    private async send(membershipEventId: string, attempt: number): Promise<void> {
        const slot = this.session.slotDescription;
        const slotId = `${slot.application}#${slot.id}`;
        const content: IRTCNotificationContent = {
            "slot_id": slotId,
            "m.mentions": { user_ids: [], room: true },
            "notification_type": "ring",
            "m.relates_to": { event_id: membershipEventId, rel_type: RelationType.Reference },
            "sender_ts": Date.now(),
            "lifetime": DM_RING_LIFETIME_MS,
            "msc4354_sticky_key": slotId,
            "m.call.intent": this.intent,
        };
        this.sending = true;
        const current = (): boolean => this.active && this.attempt === attempt;
        try {
            let response;
            try {
                response = await this.client._unstable_sendStickyEvent(
                    this.room.roomId,
                    DM_RING_LIFETIME_MS + STICKY_MARGIN_MS,
                    null,
                    EventType.RTCNotification,
                    content,
                );
            } catch (error) {
                if (!(error instanceof UnsupportedStickyEventsEndpointError)) throw error;
                if (!current()) return;
                response = await this.client.sendEvent(this.room.roomId, EventType.RTCNotification, content);
            }
            if (!current()) {
                // The user hung up while the ring was on its way: take it back, so it stops ringing at once.
                this.client
                    .redactEvent(this.room.roomId, response.event_id)
                    .catch((error) => logger.warn("Could not take back a ring sent after hanging up", error));
                return;
            }
            this.currentRing = response.event_id;
            this.checkDeclined();
        } catch (error) {
            logger.warn("Could not ring the other people in the call", error);
            // Nobody hears a ring that was not sent; the user can ring again.
            if (this.ringing && current()) {
                this.ringing = false;
                clearTimeout(this.timer);
                this.timer = undefined;
                this.setState(this.active ? "timeout" : null);
            }
        } finally {
            this.sending = false;
        }
        // A ring asked for while this one was on its way.
        this.sendIfReady();
    }

    private readonly onTimeout = (): void => {
        this.timer = undefined;
        if (!this.ringing) return;
        this.ringing = false;
        this.setState("timeout");
    };

    /**
     * Declines arrive encrypted in most conversations, so they are looked at once decrypted too. They are kept for a
     * while, as one can arrive before the send of the ring it declines has finished here.
     */
    private readonly onEvent = (event: MatrixEvent): void => {
        if (!this.active || event.getRoomId() !== this.room.roomId) return;
        if (event.getType() !== EventType.RTCDecline) return;
        const relation = event.getRelation();
        const sender = event.getSender();
        if (relation?.rel_type !== RelationType.Reference || !relation.event_id || !sender) return;
        if (sender === this.client.getUserId()) return;
        const senders = this.declines.get(relation.event_id) ?? new Set<string>();
        senders.add(sender);
        this.declines.set(relation.event_id, senders);
        while (this.declines.size > MAX_KEPT_DECLINES) this.declines.delete(this.declines.keys().next().value!);
        this.checkDeclined();
    };

    /** Whether everyone the current ring is for has declined it. */
    private checkDeclined(): void {
        if (!this.ringing || !this.currentRing) return;
        const declinedBy = this.declines.get(this.currentRing);
        if (!declinedBy || ![...this.callees].every((userId) => declinedBy.has(userId))) return;
        this.ringing = false;
        clearTimeout(this.timer);
        this.timer = undefined;
        this.setState("decline");
    }
}
