// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MatrixEvent, Room, RoomMember, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { type CallMembership, type MatrixRTCSession } from "matrix-js-sdk/src/matrixrtc";
import { stubClient } from "test-utils";

import { isPublishedLive, isUserLive, liveStreamersOf } from "./liveStreamers";
import { VOICE_STATE_EVENT_TYPE, voiceStateKey } from "./publishedVoiceState";
import { ElementCall } from "../../models/Call";
import { CallStore } from "../../stores/CallStore";

const ME = "@me:server";
const BOB = "@bob:server";
const CAROL = "@carol:server";
const ROOM_ID = "!voice:server";

function voiceState(sender: string, userId: string, deviceId: string, content: object): MatrixEvent {
    return new MatrixEvent({
        type: VOICE_STATE_EVENT_TYPE,
        state_key: voiceStateKey(userId, deviceId),
        sender,
        room_id: ROOM_ID,
        event_id: `$${sender}-${userId}-${deviceId}`,
        content,
    });
}

function member(userId: string, name: string): RoomMember {
    const m = new RoomMember(ROOM_ID, userId);
    m.name = name;
    return m;
}

/** An Element Call with just what these helpers read. */
function fakeCall(opts: {
    connected?: boolean;
    participants?: Map<RoomMember, Set<string>>;
    remoteSharerIds?: string[];
}): ElementCall {
    const call = Object.create(ElementCall.prototype) as ElementCall;
    Object.defineProperties(call, {
        roomId: { value: ROOM_ID },
        connected: { value: opts.connected ?? false },
        participants: { value: opts.participants ?? new Map() },
        screenShare: { value: { remoteSharerIds: opts.remoteSharerIds ?? [] } },
    });
    return call;
}

describe("liveStreamers", () => {
    let client: MatrixClient;
    let room: Room;

    beforeEach(() => {
        client = stubClient();
        vi.spyOn(client, "getUserId").mockReturnValue(ME);
        room = new Room(ROOM_ID, client, ME);
        vi.mocked(client.getRoom).mockImplementation((roomId) => (roomId === ROOM_ID ? room : null));
        vi.spyOn(CallStore.instance, "getCall").mockReturnValue(null);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("isPublishedLive", () => {
        it("is true when one of the person's devices says it shares its screen", () => {
            room.currentState.setStateEvents([
                voiceState(BOB, BOB, "PHONE", { muted: false }),
                voiceState(BOB, BOB, "LAPTOP", { screensharing: true }),
            ]);
            expect(isPublishedLive(room, BOB, ["PHONE", "LAPTOP"])).toBe(true);
            expect(isPublishedLive(room, BOB, ["PHONE"])).toBe(false);
        });

        it("ignores devices that do not publish the field, and states sent by someone else", () => {
            room.currentState.setStateEvents([
                voiceState(BOB, BOB, "LAPTOP", { muted: true }),
                voiceState("@mallory:server", BOB, "PHONE", { screensharing: true }),
            ]);
            expect(isPublishedLive(room, BOB, ["LAPTOP", "PHONE"])).toBe(false);
        });
    });

    describe("isUserLive", () => {
        it("is never true of the user themselves", () => {
            room.currentState.setStateEvents([voiceState(ME, ME, "MINE", { screensharing: true })]);
            vi.mocked(client.matrixRTC.getRoomSession).mockReturnValue({
                memberships: [{ userId: ME, deviceId: "MINE" } as CallMembership],
            } as unknown as MatrixRTCSession);
            expect(isUserLive(client, room, ME)).toBe(false);
        });

        it("asks the call while the user is connected to it", () => {
            room.currentState.setStateEvents([voiceState(CAROL, CAROL, "C", { screensharing: true })]);
            vi.mocked(CallStore.instance.getCall).mockReturnValue(
                fakeCall({ connected: true, remoteSharerIds: [BOB] }),
            );
            expect(isUserLive(client, room, BOB)).toBe(true);
            expect(isUserLive(client, room, CAROL)).toBe(false);
        });

        it("reads what the person's devices in the call published while the user is not connected", () => {
            const bob = member(BOB, "Bob");
            room.currentState.setStateEvents([voiceState(BOB, BOB, "B", { screensharing: true })]);
            vi.mocked(CallStore.instance.getCall).mockReturnValue(
                fakeCall({ participants: new Map([[bob, new Set(["B"])]]) }),
            );
            expect(isUserLive(client, room, BOB)).toBe(true);
            expect(isUserLive(client, room, CAROL)).toBe(false);
        });

        it("reads the room's call session when there is no call object", () => {
            room.currentState.setStateEvents([voiceState(BOB, BOB, "B", { screensharing: true })]);
            vi.mocked(client.matrixRTC.getRoomSession).mockReturnValue({
                memberships: [{ userId: BOB, deviceId: "B" } as CallMembership],
            } as unknown as MatrixRTCSession);
            expect(isUserLive(client, room, BOB)).toBe(true);
        });
    });

    describe("liveStreamersOf", () => {
        it("lists the live people in the call by name, without the user", () => {
            const participants = new Map([
                [member(ME, "Me"), new Set(["MINE"])],
                [member(CAROL, "carol"), new Set(["C"])],
                [member(BOB, "Bob"), new Set(["B"])],
                [member("@dave:server", "Dave"), new Set(["D"])],
            ]);
            room.currentState.setStateEvents([
                voiceState(ME, ME, "MINE", { screensharing: true }),
                voiceState(CAROL, CAROL, "C", { screensharing: true }),
                voiceState(BOB, BOB, "B", { screensharing: true }),
                voiceState("@dave:server", "@dave:server", "D", { screensharing: false }),
            ]);
            expect(liveStreamersOf(client, fakeCall({ participants }))).toEqual([
                { userId: BOB, displayName: "Bob", avatarUrl: undefined, initialLetter: "B" },
                { userId: CAROL, displayName: "carol", avatarUrl: undefined, initialLetter: "C" },
            ]);
        });

        it("is empty when the room is unknown", () => {
            vi.mocked(client.getRoom).mockReturnValue(null);
            expect(liveStreamersOf(client, fakeCall({}))).toEqual([]);
        });
    });
});
