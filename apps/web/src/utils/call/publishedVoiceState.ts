import { type MatrixEvent, type Room } from "matrix-js-sdk/src/matrix";

/**
 * The room state event in which each Aether device in a voice channel's call says whether it is muted, deafened or
 * sharing its screen, so that people who have not joined can see it too. Its content is
 * {@link PublishedVoiceStateContent}, or empty once the device has left.
 */
export const VOICE_STATE_EVENT_TYPE = "io.aether.call.voice_state";

/** The content of a {@link VOICE_STATE_EVENT_TYPE} event. */
export interface PublishedVoiceStateContent {
    muted: boolean;
    deafened: boolean;
    /**
     * Whether the device is sharing its screen. Devices that predate it leave it out, which reads as not sharing, and
     * readers that predate it ignore it.
     */
    screensharing?: boolean;
}

/** What {@link getPublishedVoiceState} says about a person, from all of their devices together. */
export interface PublishedVoiceState {
    muted: boolean;
    deafened: boolean;
    screensharing: boolean;
}

/**
 * The state key of a device's voice state. It starts with the user ID, like call memberships do, so that readers
 * can tell whose state it claims to be.
 */
export function voiceStateKey(userId: string, deviceId: string): string {
    return `_${userId}_${deviceId}`;
}

/**
 * Whether someone is muted, deafened or sharing their screen in a room's call, from what their devices in the call
 * have published. Like the call itself does, a person counts as muted or deafened only when all of their devices
 * are, and as sharing their screen when any of them is.
 *
 * Anyone in the room may send this event type, so a device's state only counts when its owner sent it. A state sent
 * before the device's current membership began is left out too: it is from an earlier visit, perhaps one that
 * crashed, and a client that does not publish its state would otherwise show it again when it rejoins.
 *
 * @param room - The room the call is in.
 * @param userId - Whose state to read.
 * @param deviceIds - The devices they have in the call. Older states of devices that have left are ignored.
 * @param deviceJoinedAt - When each device's current membership began, as a server timestamp, if known.
 * @returns Their state, or undefined when none of their devices has published one.
 */
export function getPublishedVoiceState(
    room: Room,
    userId: string,
    deviceIds: Iterable<string>,
    deviceJoinedAt: (deviceId: string) => number | undefined = () => undefined,
): PublishedVoiceState | undefined {
    let state: PublishedVoiceState | undefined;
    for (const deviceId of deviceIds) {
        const event = room.currentState.getStateEvents(VOICE_STATE_EVENT_TYPE, voiceStateKey(userId, deviceId));
        if (!event || !isCurrentVoiceState(event, userId, deviceJoinedAt(deviceId))) continue;
        const content = event.getContent();
        if (typeof content.muted !== "boolean" || typeof content.deafened !== "boolean") continue;
        state = {
            muted: (state?.muted ?? true) && content.muted,
            deafened: (state?.deafened ?? true) && content.deafened,
            screensharing: (state?.screensharing ?? false) || content.screensharing === true,
        };
    }
    return state;
}

/**
 * Whether a device's voice state event can be believed for its current visit to the call: its owner sent it, and
 * not before the device's current membership began.
 *
 * @param event - The device's {@link VOICE_STATE_EVENT_TYPE} event.
 * @param userId - Whose device it is.
 * @param joinedAt - When the device's current membership began, as a server timestamp, or undefined if not known.
 */
export function isCurrentVoiceState(event: MatrixEvent, userId: string, joinedAt: number | undefined): boolean {
    return event.getSender() === userId && (joinedAt === undefined || event.getTs() >= joinedAt);
}
