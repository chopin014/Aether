// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from "vitest";
import { MatrixEvent, PendingEventOrdering, Room } from "matrix-js-sdk/src/matrix";
import { createTestClient } from "test-utils";

import { getPublishedVoiceState, VOICE_STATE_EVENT_TYPE, voiceStateKey } from "./publishedVoiceState";

function voiceState(sender: string, userId: string, deviceId: string, content: object, ts = 1000): MatrixEvent {
    return new MatrixEvent({
        type: VOICE_STATE_EVENT_TYPE,
        state_key: voiceStateKey(userId, deviceId),
        sender,
        room_id: "!room:server",
        event_id: `$${sender}-${userId}-${deviceId}`,
        origin_server_ts: ts,
        content,
    });
}

describe("getPublishedVoiceState", () => {
    let room: Room;

    beforeEach(() => {
        const client = createTestClient();
        room = new Room("!room:server", client, client.getSafeUserId(), {
            pendingEventOrdering: PendingEventOrdering.Detached,
        });
    });

    it("is undefined until a device in the call has published", () => {
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"])).toBeUndefined();
        room.currentState.setStateEvents([voiceState("@alice:server", "@alice:server", "OLD", { muted: true })]);
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"])).toBeUndefined();
    });

    it("reads what a device published", () => {
        room.currentState.setStateEvents([
            voiceState("@alice:server", "@alice:server", "ALICE", { muted: true, deafened: false }),
        ]);
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"])).toEqual({
            muted: true,
            deafened: false,
            screensharing: false,
        });
    });

    it("reads a screen share, and counts someone as sharing when any of their devices is", () => {
        room.currentState.setStateEvents([
            voiceState("@alice:server", "@alice:server", "PHONE", { muted: false, deafened: false }),
            voiceState("@alice:server", "@alice:server", "LAPTOP", {
                muted: false,
                deafened: false,
                screensharing: true,
            }),
        ]);
        expect(getPublishedVoiceState(room, "@alice:server", ["PHONE", "LAPTOP"])).toMatchObject({
            screensharing: true,
        });
        // The laptop has left the call, so its share no longer counts.
        expect(getPublishedVoiceState(room, "@alice:server", ["PHONE"])).toMatchObject({ screensharing: false });
    });

    it("does not count a screen share someone else claimed for a person", () => {
        room.currentState.setStateEvents([
            voiceState("@mallory:server", "@alice:server", "ALICE", {
                muted: false,
                deafened: false,
                screensharing: true,
            }),
        ]);
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"])).toBeUndefined();
    });

    it("counts someone as muted or deafened only when all of their devices are", () => {
        room.currentState.setStateEvents([
            voiceState("@alice:server", "@alice:server", "PHONE", { muted: true, deafened: true }),
            voiceState("@alice:server", "@alice:server", "LAPTOP", { muted: true, deafened: false }),
        ]);
        expect(getPublishedVoiceState(room, "@alice:server", ["PHONE", "LAPTOP"])).toEqual({
            muted: true,
            deafened: false,
            screensharing: false,
        });
    });

    it("ignores a state someone else sent on a person's behalf", () => {
        room.currentState.setStateEvents([
            voiceState("@mallory:server", "@alice:server", "ALICE", { muted: true, deafened: true }),
        ]);
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"])).toBeUndefined();
    });

    it("ignores a cleared state", () => {
        room.currentState.setStateEvents([voiceState("@alice:server", "@alice:server", "ALICE", {})]);
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"])).toBeUndefined();
    });

    it("ignores a state from before the device's current visit to the call", () => {
        // Sent while sharing, before the client crashed; the device has since rejoined on a client that does not
        // publish its state.
        room.currentState.setStateEvents([
            voiceState(
                "@alice:server",
                "@alice:server",
                "ALICE",
                { muted: true, deafened: true, screensharing: true },
                1000,
            ),
        ]);
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"], () => 5000)).toBeUndefined();
        // Sent once the current visit had begun, or when the call cannot say, it counts.
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"], () => 1000)).toMatchObject({
            screensharing: true,
        });
        expect(getPublishedVoiceState(room, "@alice:server", ["ALICE"], () => undefined)).toMatchObject({
            screensharing: true,
        });
    });

    it("judges each device by its own visit", () => {
        room.currentState.setStateEvents([
            voiceState("@alice:server", "@alice:server", "PHONE", { muted: false, deafened: false }, 6000),
            voiceState(
                "@alice:server",
                "@alice:server",
                "LAPTOP",
                { muted: true, deafened: false, screensharing: true },
                1000,
            ),
        ]);
        const joinedAt = new Map([
            ["PHONE", 5000],
            ["LAPTOP", 5000],
        ]);
        expect(getPublishedVoiceState(room, "@alice:server", ["PHONE", "LAPTOP"], (d) => joinedAt.get(d))).toEqual({
            muted: false,
            deafened: false,
            screensharing: false,
        });
    });
});
