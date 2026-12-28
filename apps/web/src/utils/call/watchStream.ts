import { type Room } from "matrix-js-sdk/src/matrix";

import { ElementCall } from "../../models/Call";
import { CallStore } from "../../stores/CallStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";

/**
 * Watches someone's stream in a voice channel, as Discord's "Watch Stream" does: the channel's call opens with their
 * stream in view. Someone not in the call joins it to watch, straight away and without its lobby; switching from
 * another call asks first, as joining any channel does.
 *
 * @param room - The voice channel or conversation whose call the stream is in.
 * @param userId - Who shares the stream.
 */
export function watchStream(room: Room, userId: string): void {
    let call = CallStore.instance.getCall(room.roomId);
    if (call === null) {
        ElementCall.create(room);
        call = CallStore.instance.getCall(room.roomId);
    }
    // Watched as soon as the call has the stream: at once in the call, or once joined.
    if (call instanceof ElementCall) call.streamWatching.requestWatch(userId);
    defaultDispatcher.dispatch<ViewRoomPayload>({
        action: Action.ViewRoom,
        room_id: room.roomId,
        view_call: true,
        skipLobby: call?.connected ? undefined : true,
        metricsTrigger: undefined,
    });
}
