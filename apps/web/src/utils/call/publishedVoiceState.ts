import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

/**
 * Maximum age (ms) before a device's call membership `created_ts` at which a `voice_state` event is
 * still accepted as belonging to that join rather than left behind by a crashed previous session.
 */
const STALE_VOICE_STATE_GRACE_MS = 60_000;

/**
 * The room state event in which each Aether device in a voice channel's call says whether it is muted or
 * deafened, so that people who have not joined can see it too. Its content is {@link PublishedVoiceStateContent},
 * or empty once the device has left.
 */
export const VOICE_STATE_EVENT_TYPE = "io.aether.call.voice_state";

/** The content of a {@link VOICE_STATE_EVENT_TYPE} event. */
export interface PublishedVoiceStateContent {
    muted: boolean;
    deafened: boolean;
}

/**
 * The state key of a device's voice state. It starts with the user ID, like call memberships do, so that readers
 * can tell whose state it claims to be.
 */
export function voiceStateKey(userId: string, deviceId: string): string {
    return `_${userId}_${deviceId}`;
}

/**
 * Builds a map from device ID to call-membership creation timestamp (`created_ts`) for a user in a room,
 * used by {@link getPublishedVoiceState} to ignore un-cleared voice state from an earlier crashed session.
 *
 * @param client - The Matrix client holding the MatrixRTC session.
 * @param room - The room the call is in.
 * @param userId - Whose active call memberships to read.
 */
export function getCallDeviceJoinedAt(client: MatrixClient, room: Room, userId: string): ReadonlyMap<string, number> {
    const joinedAt = new Map<string, number>();
    const memberships = client.matrixRTC?.getRoomSession(room)?.memberships ?? [];
    for (const membership of memberships) {
        if (membership.userId !== userId || typeof membership.createdTs !== "function") continue;
        const ts = membership.createdTs();
        if (ts > 0) joinedAt.set(membership.deviceId, ts);
    }
    return joinedAt;
}

/**
 * Whether someone is muted or deafened in a room's call, from what their devices in the call have published.
 * Like the call itself does, a person counts as muted or deafened only when all of their devices are.
 *
 * Anyone in the room may send this event type, so a device's state only counts when its owner sent it.
 *
 * @param room - The room the call is in.
 * @param userId - Whose state to read.
 * @param deviceIds - The devices they have in the call. Older states of devices that have left are ignored.
 * @param deviceJoinedAt - Optional map of device ID to current call join timestamp; voice state events
 *     significantly older than the device's join are treated as stale leftovers from a crashed session.
 * @returns Their state, or undefined when none of their devices has published one.
 */
export function getPublishedVoiceState(
    room: Room,
    userId: string,
    deviceIds: Iterable<string>,
    deviceJoinedAt?: ReadonlyMap<string, number>,
): PublishedVoiceStateContent | undefined {
    let state: PublishedVoiceStateContent | undefined;
    for (const deviceId of deviceIds) {
        const event = room.currentState.getStateEvents(VOICE_STATE_EVENT_TYPE, voiceStateKey(userId, deviceId));
        if (!event || event.getSender() !== userId) continue;
        const joinedAt = deviceJoinedAt?.get(deviceId);
        const eventTs = event.getTs();
        if (joinedAt && joinedAt > 0 && eventTs > 0 && eventTs < joinedAt - STALE_VOICE_STATE_GRACE_MS) {
            continue;
        }
        const content = event.getContent();
        if (typeof content?.muted !== "boolean" || typeof content.deafened !== "boolean") continue;
        state = {
            muted: (state?.muted ?? true) && content.muted,
            deafened: (state?.deafened ?? true) && content.deafened,
        };
    }
    return state;
}
