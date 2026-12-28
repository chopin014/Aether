// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { watchStream } from "./watchStream";
import { StreamWatching } from "./StreamWatching";
import { ElementCall } from "../../models/Call";
import { CallStore } from "../../stores/CallStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";

const ROOM_ID = "!voice:server";
const BOB = "@bob:server";

function fakeCall(connected: boolean): ElementCall {
    const call = Object.create(ElementCall.prototype) as ElementCall;
    Object.defineProperties(call, {
        connected: { value: connected },
        streamWatching: { value: new StreamWatching() },
    });
    return call;
}

describe("watchStream", () => {
    let room: Room;

    beforeEach(() => {
        room = new Room(ROOM_ID, stubClient(), "@me:server");
        vi.spyOn(defaultDispatcher, "dispatch").mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("joins the call without its lobby and watches the stream once it is there", () => {
        const call = fakeCall(false);
        vi.spyOn(CallStore.instance, "getCall").mockReturnValue(call);
        const request = vi.spyOn(call.streamWatching, "requestWatch");

        watchStream(room, BOB);

        expect(request).toHaveBeenCalledWith(BOB);
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith({
            action: Action.ViewRoom,
            room_id: ROOM_ID,
            view_call: true,
            skipLobby: true,
            metricsTrigger: undefined,
        });
    });

    it("only opens the call when the user is already in it", () => {
        const call = fakeCall(true);
        vi.spyOn(CallStore.instance, "getCall").mockReturnValue(call);
        const request = vi.spyOn(call.streamWatching, "requestWatch");

        watchStream(room, BOB);

        expect(request).toHaveBeenCalledWith(BOB);
        expect(defaultDispatcher.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ action: Action.ViewRoom, view_call: true, skipLobby: undefined }),
        );
    });

    it("creates the room's call when there is none yet", () => {
        const call = fakeCall(false);
        const getCall = vi.spyOn(CallStore.instance, "getCall").mockReturnValueOnce(null).mockReturnValue(call);
        const create = vi.spyOn(ElementCall, "create").mockImplementation(() => {});
        const request = vi.spyOn(call.streamWatching, "requestWatch");

        watchStream(room, BOB);

        expect(create).toHaveBeenCalledWith(room);
        expect(getCall).toHaveBeenCalledTimes(2);
        expect(request).toHaveBeenCalledWith(BOB);
    });
});
