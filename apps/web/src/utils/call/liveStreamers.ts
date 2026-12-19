import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { type DesktopCallStageCallee } from "@element-hq/web-shared-components";

import { VOICE_STATE_EVENT_TYPE, voiceStateKey } from "./publishedVoiceState";
import { type Call, ElementCall } from "../../models/Call";
import { CallStore } from "../../stores/CallStore";
import { mediaFromMxc } from "../../customisations/Media";
import { getInitialLetter } from "../../Avatar";

/**
 * Whether one of someone's devices in a room's call says it shares its screen, in the `screensharing` field of its
 * published voice state. Only devices that publish the field count; a device that does not is not live.
 *
 * @param room - The room the call is in.
 * @param userId - Whose devices to read.
 * @param deviceIds - The devices they have in the call.
 */
export function isPublishedLive(room: Room, userId: string, deviceIds: Iterable<string>): boolean {
    for (const deviceId of deviceIds) {
        const event = room.currentState.getStateEvents(VOICE_STATE_EVENT_TYPE, voiceStateKey(userId, deviceId));
        if (event?.getSender() === userId && event.getContent().screensharing === true) return true;
    }
    return false;
}

/** The devices someone has in a room's call: from the call while there is one, else from the room's session. */
function devicesInCall(client: MatrixClient, room: Room, call: Call | null, userId: string): Iterable<string> {
    if (call) {
        for (const [member, devices] of call.participants) if (member.userId === userId) return devices;
        return [];
    }
    return client.matrixRTC
        .getRoomSession(room)
        .memberships.filter((membership) => membership.userId === userId)
        .map((membership) => membership.deviceId);
}

/**
 * Whether someone shares their screen in a room's call. In the call, the call itself says so; outside it, what their
 * devices published.
 *
 * @param client - The user's client.
 * @param room - The room the call is in.
 * @param userId - The person to ask about; never the user, whose own share is not something to watch.
 */
export function isUserLive(client: MatrixClient, room: Room, userId: string): boolean {
    if (userId === client.getUserId()) return false;
    const call = CallStore.instance.getCall(room.roomId);
    if (call instanceof ElementCall && call.connected) return call.screenShare.remoteSharerIds.includes(userId);
    return isPublishedLive(room, userId, devicesInCall(client, room, call, userId));
}

/** The people in a call who are live, by what their devices published, to offer their streams before joining. */
export function liveStreamersOf(client: MatrixClient, call: ElementCall): DesktopCallStageCallee[] {
    const room = client.getRoom(call.roomId);
    if (!room) return [];
    const me = client.getUserId();
    return [...call.participants]
        .filter(([member, devices]) => member.userId !== me && isPublishedLive(room, member.userId, devices))
        .map(([member]) => {
            const mxc = member.getMxcAvatarUrl();
            return {
                userId: member.userId,
                displayName: member.name,
                avatarUrl: mxc ? (mediaFromMxc(mxc, client).getSquareThumbnailHttp(96) ?? undefined) : undefined,
                initialLetter: getInitialLetter(member.name || member.userId) || "?",
            };
        })
        .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.userId.localeCompare(b.userId));
}
