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

function voiceState(sender: string, userId: string, deviceId: string, content: object, ts = 1000): MatrixEvent {
    return new MatrixEvent({
        type: VOICE_STATE_EVENT_TYPE,
        state_key: voiceStateKey(userId, deviceId),
        sender,
        room_id: ROOM_ID,
        event_id: `$${sender}-${userId}-${deviceId}`,
        origin_server_ts: ts,
        content,
    });
}

/** What a device in the call publishes about itself while sharing its screen, or not. */
const sharing = (screensharing: boolean): object => ({ muted: false, deafened: false, screensharing });

/** A device's membership in the room's call session, begun at the given time. */
function membership(userId: string, deviceId: string, createdTs = 0): CallMembership {
    return { sender: userId, userId, deviceId, createdTs: () => createdTs } as unknown as CallMembership;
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
    /** When each device's current membership began, by user ID and device ID. */
    joinedAt?: Record<string, Record<string, number>>;
}): ElementCall {
    const call = Object.create(ElementCall.prototype) as ElementCall;
    Object.defineProperties(call, {
        roomId: { value: ROOM_ID },
        connected: { value: opts.connected ?? false },
        participants: { value: opts.participants ?? new Map() },
        screenShare: { value: { remoteSharerIds: opts.remoteSharerIds ?? [] } },
        deviceJoinedAt: {
            value: (userId: string, deviceId: string): number | undefined => opts.joinedAt?.[userId]?.[deviceId],
        },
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
                voiceState(BOB, BOB, "LAPTOP", sharing(true)),
            ]);
            expect(isPublishedLive(room, BOB, ["PHONE", "LAPTOP"])).toBe(true);
            expect(isPublishedLive(room, BOB, ["PHONE"])).toBe(false);
        });

        it("ignores devices that do not publish the field, and states sent by someone else", () => {
            room.currentState.setStateEvents([
                voiceState(BOB, BOB, "LAPTOP", { muted: true }),
                voiceState("@mallory:server", BOB, "PHONE", sharing(true)),
            ]);
            expect(isPublishedLive(room, BOB, ["LAPTOP", "PHONE"])).toBe(false);
        });

        it("ignores a share from before the device's current visit to the call", () => {
            // Sent while sharing, before the client crashed; the device has since rejoined without sharing.
            room.currentState.setStateEvents([voiceState(BOB, BOB, "LAPTOP", sharing(true), 1000)]);
            expect(isPublishedLive(room, BOB, ["LAPTOP"], () => 5000)).toBe(false);
            // Sent once the current visit had begun, or when the call cannot say, it counts.
            expect(isPublishedLive(room, BOB, ["LAPTOP"], () => 1000)).toBe(true);
            expect(isPublishedLive(room, BOB, ["LAPTOP"], () => undefined)).toBe(true);
        });
    });

    describe("isUserLive", () => {
        it("is never true of the user themselves", () => {
            room.currentState.setStateEvents([voiceState(ME, ME, "MINE", sharing(true))]);
            vi.mocked(client.matrixRTC.getRoomSession).mockReturnValue({
                memberships: [membership(ME, "MINE")],
            } as unknown as MatrixRTCSession);
            expect(isUserLive(client, room, ME)).toBe(false);
        });

        it("asks the call while the user is connected to it", () => {
            room.currentState.setStateEvents([voiceState(CAROL, CAROL, "C", sharing(true))]);
            vi.mocked(CallStore.instance.getCall).mockReturnValue(
                fakeCall({ connected: true, remoteSharerIds: [BOB] }),
            );
            expect(isUserLive(client, room, BOB)).toBe(true);
            expect(isUserLive(client, room, CAROL)).toBe(false);
        });

        it("reads what the person's devices in the call published while the user is not connected", () => {
            const bob = member(BOB, "Bob");
            room.currentState.setStateEvents([voiceState(BOB, BOB, "B", sharing(true))]);
            vi.mocked(CallStore.instance.getCall).mockReturnValue(
                fakeCall({ participants: new Map([[bob, new Set(["B"])]]) }),
            );
            expect(isUserLive(client, room, BOB)).toBe(true);
            expect(isUserLive(client, room, CAROL)).toBe(false);
        });

        it("reads the room's call session when there is no call object", () => {
            room.currentState.setStateEvents([voiceState(BOB, BOB, "B", sharing(true))]);
            vi.mocked(client.matrixRTC.getRoomSession).mockReturnValue({
                memberships: [membership(BOB, "B")],
            } as unknown as MatrixRTCSession);
            expect(isUserLive(client, room, BOB)).toBe(true);
        });

        it("is not live from a share sent before the device rejoined the call", () => {
            const bob = member(BOB, "Bob");
            room.currentState.setStateEvents([voiceState(BOB, BOB, "B", sharing(true), 1000)]);
            vi.mocked(CallStore.instance.getCall).mockReturnValue(
                fakeCall({ participants: new Map([[bob, new Set(["B"])]]), joinedAt: { [BOB]: { B: 5000 } } }),
            );
            expect(isUserLive(client, room, BOB)).toBe(false);

            vi.mocked(CallStore.instance.getCall).mockReturnValue(null);
            vi.mocked(client.matrixRTC.getRoomSession).mockReturnValue({
                memberships: [membership(BOB, "B", 5000)],
            } as unknown as MatrixRTCSession);
            expect(isUserLive(client, room, BOB)).toBe(false);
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
                voiceState(ME, ME, "MINE", sharing(true)),
                voiceState(CAROL, CAROL, "C", sharing(true)),
                voiceState(BOB, BOB, "B", sharing(true)),
                voiceState("@dave:server", "@dave:server", "D", sharing(false)),
            ]);
            expect(liveStreamersOf(client, fakeCall({ participants }))).toEqual([
                { userId: BOB, displayName: "Bob", avatarUrl: undefined, initialLetter: "B" },
                { userId: CAROL, displayName: "carol", avatarUrl: undefined, initialLetter: "C" },
            ]);
        });

        it("leaves out someone whose share was sent before their device rejoined the call", () => {
            const participants = new Map([[member(BOB, "Bob"), new Set(["B"])]]);
            room.currentState.setStateEvents([voiceState(BOB, BOB, "B", sharing(true), 1000)]);
            expect(liveStreamersOf(client, fakeCall({ participants, joinedAt: { [BOB]: { B: 5000 } } }))).toEqual([]);
        });

        it("is empty when the room is unknown", () => {
            vi.mocked(client.getRoom).mockReturnValue(null);
            expect(liveStreamersOf(client, fakeCall({}))).toEqual([]);
        });
    });
});
