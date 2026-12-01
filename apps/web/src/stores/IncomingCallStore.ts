/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    ClientEvent,
    EventType,
    MatrixEventEvent,
    RoomEvent,
    TypedEventEmitter,
    type MatrixEvent,
    type Room,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import {
    MatrixRTCSessionEvent,
    MatrixRTCSessionManagerEvents,
    type IRTCNotificationContent,
} from "matrix-js-sdk/src/matrixrtc";

import { getNotificationEventSendTs } from "../toasts/IncomingCallToast";
import { CallStore, CallStoreEvent } from "./CallStore";
import { ElementCall } from "../models/Call";
import { prepareCallSoon } from "../components/views/voip/prepareElementCall";

/** How long a call rings when its notification does not say. */
const DEFAULT_RING_TIME_MS = 90 * 1000;

/** A call that is ringing on this device and waiting for the user to answer or decline it. */
export interface IncomingCall {
    /** Identifies the call in its room; the same key as the incoming call toast. */
    readonly key: string;
    /** The room the call is in. */
    readonly room: Room;
    /** The MatrixRTC notification that started the ringing. */
    readonly notificationEvent: MatrixEvent;
    /** Whether the caller rang this user directly, rather than announcing a call in a group room. */
    readonly ring: boolean;
    /** Whether the caller started a voice call rather than a video call. */
    readonly voiceOnly: boolean;
}

export const INCOMING_CALLS_CHANGED = "incoming_calls_changed";

/**
 * Whether this device is in a room's call or on its way in: a call ringing here then has nothing left to ask. Only this
 * device counts. A membership of the user's from another device may be left over from a call that ended without
 * leaving, so it does not stop a ring.
 */
export function isInCallHere(room: Room): boolean {
    const call = CallStore.instance.getCall(room.roomId);
    if (call instanceof ElementCall && call.joinRequested) return true;
    if (call?.connected) return true;
    return !!room.client.matrixRTC?.getRoomSession(room)?.isJoined();
}

type EventMap = { [INCOMING_CALLS_CHANGED]: () => void };

/**
 * The calls ringing on this device. A call stops ringing when it is answered or declined here or on another of the
 * user's devices, when the caller hangs up, when its notification is redacted, or when its lifetime runs out. Ringing
 * is tracked here rather than in the popup so it keeps working whatever is on screen.
 */
export class IncomingCallStore extends TypedEventEmitter<typeof INCOMING_CALLS_CHANGED, EventMap> {
    public static readonly instance = new IncomingCallStore();

    private readonly entries = new Map<string, { call: IncomingCall; stop: () => void }>();
    private list: readonly IncomingCall[] = [];

    /** The ringing calls, oldest first. A new array whenever the calls change. */
    public get calls(): readonly IncomingCall[] {
        return this.list;
    }

    /** Whether the call with this key is ringing. */
    public has(key: string): boolean {
        return this.entries.has(key);
    }

    /**
     * Start ringing for a call. Does nothing if the call is already ringing.
     * @param key The call's key, from {@link getIncomingCallToastKey}.
     * @param room The room the call is in.
     * @param notificationEvent The MatrixRTC notification for the call.
     */
    public add(key: string, room: Room, notificationEvent: MatrixEvent): void {
        if (this.entries.has(key)) return;
        const content = notificationEvent.getContent<Partial<IRTCNotificationContent>>();
        const call: IncomingCall = {
            key,
            room,
            notificationEvent,
            ring: content.notification_type === "ring",
            voiceOnly: content["m.call.intent"] === "audio",
        };
        this.entries.set(key, { call, stop: this.watch(call) });
        this.update();
        // Answering should not wait for the call service or the homeserver: get them ready while it rings.
        prepareCallSoon(room);
    }

    /** Stop ringing for a call, for example because the user answered it. */
    public dismiss(key: string): void {
        const entry = this.entries.get(key);
        if (!entry) return;
        this.entries.delete(key);
        entry.stop();
        this.update();
    }

    /** Stop ringing for a call and tell the caller and the user's other devices that it was declined. */
    public decline(key: string): void {
        const call = this.entries.get(key)?.call;
        if (!call) return;
        // Silence the ring first; the decline is only a courtesy to the caller and may be slow.
        this.dismiss(key);
        const eventId = call.notificationEvent.getId();
        if (!eventId) return;
        call.room.client
            .sendRtcDecline(call.room.roomId, eventId)
            .catch((error) => logger.warn("Could not send the call decline", error));
    }

    /** Stop every ringing call without declining any of them. */
    public reset(): void {
        if (this.entries.size === 0) return;
        for (const { stop } of this.entries.values()) stop();
        this.entries.clear();
        this.update();
    }

    private update(): void {
        this.list = [...this.entries.values()].map(({ call }) => call);
        this.emit(INCOMING_CALLS_CHANGED);
    }

    /** Watch for everything that ends the ringing for a call. Returns a function that stops watching. */
    private watch(call: IncomingCall): () => void {
        const { key, room, notificationEvent } = call;
        const client = room.client;
        const dismiss = (): void => this.dismiss(key);
        const content = notificationEvent.getContent<Partial<IRTCNotificationContent>>();
        const caller = notificationEvent.getSender();
        const me = client.getUserId();

        const lifetime = content.lifetime ?? DEFAULT_RING_TIME_MS;
        const timeout = setTimeout(dismiss, getNotificationEventSendTs(notificationEvent) + lifetime - Date.now());

        const onRedaction = (event: MatrixEvent): void => {
            const ids = [notificationEvent.getId(), notificationEvent.getRelation()?.event_id];
            if (ids.includes(event.getId())) dismiss();
        };

        // A decline sent by another of the user's devices. Declines are encrypted in most conversations, so they are
        // looked at once decrypted too.
        const onEvent = (event: MatrixEvent): void => {
            if (
                event.getRoomId() === room.roomId &&
                event.getType() === EventType.RTCDecline &&
                event.getSender() === me &&
                event.relationEventId === notificationEvent.getId()
            ) {
                dismiss();
            }
        };

        // The caller hung up before anyone answered, or the user answered on another device. Memberships of the
        // user's that were there when the ring started may be left over from an earlier call, so only a new
        // participation counts as answering: one that was not there, told apart by device and by when it joined (a
        // participation keeps that through renewals).
        const session = client.matrixRTC.getRoomSession(room);
        type Participation = { deviceId: string; eventId?: string; createdTs?: () => number };
        const participation = (m: Participation): string => `${m.deviceId}|${m.createdTs?.() ?? m.eventId}`;
        const ownAtStart = new Set(session.memberships.filter((m) => m.userId === me).map(participation));
        // The ring belongs to the caller's device whose membership it refers to; their other devices may have
        // memberships left over. That membership may reach the call a moment after the ring: they hung up only once
        // it was seen gone.
        const ringingMembership = notificationEvent.getRelation()?.event_id;
        let callerDevice: string | undefined;
        let callerSeen = false;
        const isCaller = (m: { userId: string; deviceId: string; eventId?: string }): boolean =>
            m.userId === caller && (callerDevice === undefined || m.deviceId === callerDevice);
        const onMemberships = (): void => {
            const memberships = session.memberships;
            callerDevice ??= memberships.find((m) => m.userId === caller && m.eventId === ringingMembership)?.deviceId;
            const callerIn = memberships.some(isCaller);
            if (callerSeen && !callerIn) return dismiss();
            callerSeen ||= callerIn;
            if (memberships.some((m) => m.userId === me && !ownAtStart.has(participation(m)))) dismiss();
        };
        onMemberships();
        const onSessionEnded = (roomId: string): void => {
            if (roomId === room.roomId) dismiss();
        };
        // The user is joining this call here, by answering or by calling at the same moment: stop ringing at once.
        const onCallsHere = (): void => {
            if (isInCallHere(room)) dismiss();
        };

        room.on(MatrixEventEvent.BeforeRedaction, onRedaction);
        room.on(RoomEvent.Timeline, onEvent);
        client.on(MatrixEventEvent.Decrypted, onEvent);
        client.on(ClientEvent.Event, onEvent);
        session.on(MatrixRTCSessionEvent.MembershipsChanged, onMemberships);
        client.matrixRTC.on(MatrixRTCSessionManagerEvents.SessionEnded, onSessionEnded);
        CallStore.instance.on(CallStoreEvent.JoiningCalls, onCallsHere);
        CallStore.instance.on(CallStoreEvent.ConnectedCalls, onCallsHere);
        return () => {
            clearTimeout(timeout);
            room.off(MatrixEventEvent.BeforeRedaction, onRedaction);
            room.off(RoomEvent.Timeline, onEvent);
            client.off(MatrixEventEvent.Decrypted, onEvent);
            client.off(ClientEvent.Event, onEvent);
            session.off(MatrixRTCSessionEvent.MembershipsChanged, onMemberships);
            client.matrixRTC.off(MatrixRTCSessionManagerEvents.SessionEnded, onSessionEnded);
            CallStore.instance.off(CallStoreEvent.JoiningCalls, onCallsHere);
            CallStore.instance.off(CallStoreEvent.ConnectedCalls, onCallsHere);
        };
    }
}
