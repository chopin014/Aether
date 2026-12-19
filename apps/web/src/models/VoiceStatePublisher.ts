import { EventType, type MatrixClient, type MatrixEvent, type Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import { type Call, CallEvent, ConnectionState } from "./Call";
import {
    isCurrentVoiceState,
    type PublishedVoiceStateContent,
    VOICE_STATE_EVENT_TYPE,
    voiceStateKey,
} from "../utils/call/publishedVoiceState";

const logger = rootLogger.getChild("VoiceStatePublisher");

/** How long to wait for mute and deafen toggles to settle before telling the room, so a burst sends one event. */
export const VOICE_STATE_PUBLISH_DELAY_MS = 750;

/** How long to wait before sending again after a send failed; it doubles with each failure in a row. */
export const VOICE_STATE_RETRY_MIN_MS = 1_000;
/** The longest wait between attempts while the homeserver keeps refusing. */
export const VOICE_STATE_RETRY_MAX_MS = 30_000;

/**
 * Keeps this device's {@link VOICE_STATE_EVENT_TYPE} state in a voice channel current while it is in the call, and
 * clears it on leaving, so that people who have not joined can see who is muted, deafened or sharing their screen.
 *
 * Existing channels do not let everyone send the event, so the first person who joins and can change the room's
 * permissions lets everyone send it, and nothing else.
 */
export class VoiceStatePublisher {
    private timer?: number;
    private retryTimer?: number;
    private retryDelayMs = VOICE_STATE_RETRY_MIN_MS;
    private disposed = false;
    /**
     * What we last sent, which the room's state only shows once it comes back through sync, and when this device's
     * membership began at the time, if known.
     */
    private lastSent?: { content: Partial<PublishedVoiceStateContent>; joinedAt: number | undefined };
    /**
     * Whether a send is on its way. Only one is sent at a time, so an earlier state can never land after a later one;
     * a change meanwhile is sent once it is done.
     */
    private sending = false;
    private sendWhenDone = false;

    public constructor(
        private readonly call: Call,
        private readonly room: Room,
        private readonly client: MatrixClient,
    ) {
        call.on(CallEvent.VoiceStates, this.schedule);
        call.on(CallEvent.ScreenShare, this.schedule);
        // Readers ignore a state sent before this device's membership began, so look again when it changes.
        call.on(CallEvent.Participants, this.schedule);
        call.on(CallEvent.ConnectionState, this.onConnectionState);
        room.on(RoomStateEvent.Events, this.onRoomState);
    }

    public dispose(): void {
        this.disposed = true;
        window.clearTimeout(this.timer);
        window.clearTimeout(this.retryTimer);
        this.call.off(CallEvent.VoiceStates, this.schedule);
        this.call.off(CallEvent.ScreenShare, this.schedule);
        this.call.off(CallEvent.Participants, this.schedule);
        this.call.off(CallEvent.ConnectionState, this.onConnectionState);
        this.room.off(RoomStateEvent.Events, this.onRoomState);
    }

    private readonly onConnectionState = (state: ConnectionState): void => {
        if (state === ConnectionState.Connected) {
            void this.allowEveryoneToPublish();
            this.schedule();
        } else if (state === ConnectionState.Disconnected) {
            // The call may be torn down right after, so the leave is not delayed.
            window.clearTimeout(this.timer);
            this.publish();
        }
    };

    /** Once we are allowed to send the event, send what is waiting to be sent. */
    private readonly onRoomState = (event: MatrixEvent): void => {
        if (event.getType() === EventType.RoomPowerLevels) this.schedule();
    };

    private readonly schedule = (): void => {
        if (this.disposed) return;
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(this.publish, VOICE_STATE_PUBLISH_DELAY_MS);
    };

    /** What this device's state should say now, or undefined while the call has not reported it yet. */
    private desiredContent(): PublishedVoiceStateContent | Record<string, never> | undefined {
        if (this.call.connectionState !== ConnectionState.Connected) return {};
        const own = this.call.voiceStates.get(this.client.getSafeUserId());
        return own
            ? { muted: own.muted, deafened: own.deafened, screensharing: this.call.screenShare.sharing }
            : undefined;
    }

    private readonly publish = (): void => {
        if (this.sending) {
            this.sendWhenDone = true;
            return;
        }
        window.clearTimeout(this.retryTimer);
        this.retryTimer = undefined;

        const userId = this.client.getSafeUserId();
        const deviceId = this.client.getDeviceId();
        const content = this.desiredContent();
        if (!deviceId || !content) return;

        const stateKey = voiceStateKey(userId, deviceId);
        const current = this.currentContent(userId, deviceId, stateKey);
        if (
            current.muted === content.muted &&
            current.deafened === content.deafened &&
            // A state from before screen sharing was published leaves it out, which means not sharing.
            (current.screensharing ?? false) === (content.screensharing ?? false)
        ) {
            return;
        }
        if (!this.room.currentState.maySendStateEvent(VOICE_STATE_EVENT_TYPE, userId)) return;

        this.sending = true;
        this.sendWhenDone = false;
        this.lastSent = { content, joinedAt: this.call.deviceJoinedAt(userId, deviceId) };
        this.client.sendStateEvent(this.room.roomId, VOICE_STATE_EVENT_TYPE, content, stateKey).then(
            () => {
                this.sending = false;
                this.retryDelayMs = VOICE_STATE_RETRY_MIN_MS;
                // Whatever changed while this was on its way is sent now, so the latest state wins.
                if (this.sendWhenDone) this.publish();
            },
            (error) => {
                this.sending = false;
                // Compare with the room again, so the state is sent again unless the room already says it.
                this.lastSent = undefined;
                logger.warn(`Could not publish voice state in ${this.room.roomId}`, error);
                this.retry();
            },
        );
    };

    /**
     * What the room says, or will once our last send comes back through sync, about this device during its current
     * visit to the call. A state from before this device's membership began does not count, as readers ignore it too.
     */
    private currentContent(userId: string, deviceId: string, stateKey: string): Partial<PublishedVoiceStateContent> {
        const joinedAt = this.call.deviceJoinedAt(userId, deviceId);
        // Our last send was for this visit, unless the membership it was sent under has since been replaced, or
        // only appeared after it.
        if (this.lastSent && this.lastSent.joinedAt === joinedAt) return this.lastSent.content;
        const event = this.room.currentState.getStateEvents(VOICE_STATE_EVENT_TYPE, stateKey);
        return event && isCurrentVoiceState(event, userId, joinedAt) ? event.getContent() : {};
    }

    /**
     * Sends the current state again after a failed send, waiting longer after each failure in a row. Nothing else may
     * happen in the call to prompt a send, and a share that stopped would otherwise stay LIVE for everyone. It keeps
     * trying until a send succeeds or the call is gone.
     */
    private retry(): void {
        if (this.disposed) return;
        window.clearTimeout(this.retryTimer);
        const delay = this.retryDelayMs;
        this.retryDelayMs = Math.min(delay * 2, VOICE_STATE_RETRY_MAX_MS);
        this.retryTimer = window.setTimeout(this.publish, delay);
    }

    /**
     * Adds the voice state event to the room's permissions at the level everyone has, when the room does not
     * mention it yet and we may change permissions. The rest of the permissions are sent back exactly as they are.
     */
    private async allowEveryoneToPublish(): Promise<void> {
        const state = this.room.currentState;
        const powerLevels = state.getStateEvents(EventType.RoomPowerLevels, "");
        if (!powerLevels) return;
        const content = powerLevels.getContent();
        const events: Record<string, number> = content.events ?? {};
        if (events[VOICE_STATE_EVENT_TYPE] !== undefined) return;
        if (!state.maySendStateEvent(EventType.RoomPowerLevels, this.client.getSafeUserId())) return;

        try {
            await this.client.sendStateEvent(this.room.roomId, EventType.RoomPowerLevels, {
                ...content,
                events: { ...events, [VOICE_STATE_EVENT_TYPE]: 0 },
            });
        } catch (error) {
            logger.warn(`Could not let everyone publish voice state in ${this.room.roomId}`, error);
        }
    }
}
