/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi, type Mocked } from "vitest";
import {
    EventType,
    MatrixEventEvent,
    Room,
    RoomEvent,
    TypedEventEmitter,
    UnsupportedStickyEventsEndpointError,
    type MatrixClient,
    type MatrixEvent,
} from "matrix-js-sdk/src/matrix";
import { MatrixRTCSessionEvent, type CallMembership, type MatrixRTCSession } from "matrix-js-sdk/src/matrixrtc";

import { mkEvent, mkMembership, stubClient } from "test-utils";
import {
    DM_ABSENT_AFTER_MS,
    DM_ABSENT_AFTER_OLD_MS,
    DM_OLD_MEMBERSHIP_MS,
    DM_RING_LIFETIME_MS,
    DM_RING_OUTCOME_SHOWN_MS,
    DmCallRinger,
    DmCallRingerEvent,
} from "./DmCallRinger";

const OTHER = "@pon:example.org";

describe("DmCallRinger", () => {
    let client: Mocked<MatrixClient>;
    let room: Room;
    let session: MatrixRTCSession;
    let ringer: DmCallRinger;
    let ringId = 0;

    const me = (): string => client.getSafeUserId();
    const membership = (userId: string, deviceId: string, eventId: string, createdTs = Date.now()): CallMembership =>
        ({ userId, deviceId, eventId, createdTs: () => createdTs }) as unknown as CallMembership;
    const setMemberships = (memberships: CallMembership[]): void => {
        session.memberships = memberships;
        session.emit(MatrixRTCSessionEvent.MembershipsChanged, [], memberships);
    };
    const sentRings = (): unknown[][] =>
        vi.mocked(client.sendEvent).mock.calls.filter(([, type]) => type === EventType.RTCNotification);
    const decline = (sender: string, ring: string): MatrixEvent =>
        mkEvent({
            event: true,
            type: EventType.RTCDecline,
            user: sender,
            room: room.roomId,
            content: { "m.relates_to": { rel_type: "m.reference", event_id: ring } },
        });

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        client = vi.mocked(stubClient());
        client.getDeviceId.mockReturnValue("HERE");
        vi.mocked(client._unstable_sendStickyEvent).mockRejectedValue(
            new UnsupportedStickyEventsEndpointError("unsupported", "sendStickyEvent"),
        );
        ringId = 0;
        vi.mocked(client.redactEvent).mockResolvedValue({ event_id: "$redaction" });
        vi.mocked(client.sendEvent).mockImplementation(async () => ({ event_id: `$ring${++ringId}` }));
        room = new Room("!dm:example.org", client, me());
        room.currentState.setStateEvents([
            mkMembership({ event: true, room: room.roomId, user: me(), mship: "join" }),
            mkMembership({ event: true, room: room.roomId, user: OTHER, mship: "join" }),
        ]);
        session = new TypedEventEmitter() as unknown as MatrixRTCSession;
        session.memberships = [];
        Object.assign(session, { slotDescription: { application: "m.call", id: "ROOM" } });
        ringer = new DmCallRinger(client, room, session);
    });

    afterEach(() => {
        ringer.dispose();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("shows ringing from the click and rings once this join's membership is in the call", async () => {
        const states: unknown[] = [];
        ringer.on(DmCallRingerEvent.State, (state) => states.push(state));
        ringer.start("audio");
        expect(ringer.state).toBe("ringing");
        expect(sentRings()).toHaveLength(0);

        setMemberships([membership(me(), "HERE", "$join")]);
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
        expect(sentRings()[0][2]).toMatchObject({
            "notification_type": "ring",
            "m.relates_to": { rel_type: "m.reference", event_id: "$join" },
            "m.call.intent": "audio",
            "slot_id": "m.call#ROOM",
            "lifetime": DM_RING_LIFETIME_MS,
        });
        expect(states).toEqual(["ringing"]);
    });

    it("rings although a membership of ours from the call just left is still there", async () => {
        session.memberships = [membership(me(), "HERE", "$previous"), membership(me(), "PHONE", "$phone")];
        ringer.start("video");
        setMemberships([membership(me(), "HERE", "$previous"), membership(me(), "PHONE", "$phone")]);
        expect(sentRings()).toHaveLength(0);
        setMemberships([membership(me(), "HERE", "$join"), membership(me(), "PHONE", "$phone")]);
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
        expect(sentRings()[0][2]).toMatchObject({ "m.relates_to": { event_id: "$join" }, "m.call.intent": "video" });
    });

    it("does not ring someone who is already in the call", () => {
        session.memberships = [membership(OTHER, "THERE", "$there")];
        ringer.start("audio");
        expect(ringer.state).toBeNull();
        setMemberships([membership(OTHER, "THERE", "$there"), membership(me(), "HERE", "$join")]);
        expect(sentRings()).toHaveLength(0);
    });

    it("does not ring when the other person gets in first, as when both call at once", () => {
        ringer.start("audio");
        setMemberships([membership(OTHER, "THERE", "$there"), membership(me(), "HERE", "$join")]);
        expect(ringer.state).toBeNull();
        expect(sentRings()).toHaveLength(0);
    });

    it("stops ringing when the other person answers", async () => {
        ringer.start("audio");
        setMemberships([membership(me(), "HERE", "$join")]);
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
        setMemberships([membership(me(), "HERE", "$join"), membership(OTHER, "THERE", "$there")]);
        expect(ringer.state).toBeNull();
    });

    it("reports a decline that only reads as one once decrypted, then keeps the user in the call", async () => {
        ringer.start("audio");
        setMemberships([membership(me(), "HERE", "$join")]);
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));

        // A decline of some other ring, or from someone who was not rung, changes nothing.
        client.emit(MatrixEventEvent.Decrypted, decline(OTHER, "$elsewhere"));
        room.emit(RoomEvent.Timeline, decline("@stranger:example.org", "$ring1"), room, false, false, {} as never);
        expect(ringer.state).toBe("ringing");

        client.emit(MatrixEventEvent.Decrypted, decline(OTHER, "$ring1"));
        expect(ringer.state).toBe("decline");
        vi.advanceTimersByTime(DM_RING_OUTCOME_SHOWN_MS);
        expect(ringer.state).toBeNull();
    });

    it("gives up when nobody answers, and can ring again", async () => {
        ringer.start("audio");
        setMemberships([membership(me(), "HERE", "$join")]);
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
        vi.advanceTimersByTime(DM_RING_LIFETIME_MS);
        expect(ringer.state).toBe("timeout");

        ringer.ringAgain();
        expect(ringer.state).toBe("ringing");
        await vi.waitFor(() => expect(sentRings()).toHaveLength(2));
        expect(sentRings()[1][2]).toMatchObject({ "m.relates_to": { event_id: "$join" } });
    });

    it("stops ringing when the user leaves", async () => {
        ringer.start("audio");
        ringer.stop();
        expect(ringer.state).toBeNull();
        setMemberships([membership(me(), "HERE", "$join")]);
        await Promise.resolve();
        expect(sentRings()).toHaveLength(0);
    });

    it("takes someone whose old membership never brings media as not in the call, and rings them", async () => {
        const leftover = membership(OTHER, "DEAD", "$dead", Date.now() - DM_OLD_MEMBERSHIP_MS);
        session.memberships = [leftover];
        const absent = vi.fn();
        ringer.on(DmCallRingerEvent.Absent, absent);
        ringer.start("audio");
        // They seem to be in the call, so nobody is rung yet.
        expect(ringer.state).toBeNull();
        setMemberships([leftover, membership(me(), "HERE", "$join")]);
        expect(sentRings()).toHaveLength(0);

        ringer.reportWaitingForMedia(new Set([OTHER]));
        vi.advanceTimersByTime(DM_ABSENT_AFTER_OLD_MS - 1);
        expect(ringer.absent.size).toBe(0);
        vi.advanceTimersByTime(1);
        expect(ringer.absent).toEqual(new Set([OTHER]));
        expect(absent).toHaveBeenCalledOnce();
        expect(ringer.state).toBe("ringing");
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));

        // Their live device answers: they are in the call.
        ringer.reportWaitingForMedia(new Set());
        expect(ringer.absent.size).toBe(0);
        expect(ringer.state).toBeNull();
    });

    it("gives someone who only just joined longer to bring media", () => {
        session.memberships = [membership(OTHER, "NEW", "$new")];
        ringer.start("audio");
        ringer.reportWaitingForMedia(new Set([OTHER]));
        vi.advanceTimersByTime(DM_ABSENT_AFTER_OLD_MS);
        expect(ringer.absent.size).toBe(0);
        vi.advanceTimersByTime(DM_ABSENT_AFTER_MS - DM_ABSENT_AFTER_OLD_MS);
        expect(ringer.absent).toEqual(new Set([OTHER]));
        ringer.stop();
        expect(ringer.absent.size).toBe(0);
    });

    it("rings someone whose membership disappears before they were ever heard", async () => {
        const leftover = membership(OTHER, "DEAD", "$dead");
        session.memberships = [leftover];
        ringer.start("audio");
        expect(ringer.state).toBeNull();
        setMemberships([leftover, membership(me(), "HERE", "$join")]);
        // Their app came back and removed it: nobody was rung yet, so ring now.
        setMemberships([membership(me(), "HERE", "$join")]);
        expect(ringer.state).toBe("ringing");
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
    });

    it("does not ring again on its own when someone who was heard leaves", () => {
        session.memberships = [membership(OTHER, "THERE", "$there")];
        ringer.start("audio");
        setMemberships([membership(OTHER, "THERE", "$there"), membership(me(), "HERE", "$join")]);
        ringer.reportWaitingForMedia(new Set(), new Set([OTHER]));
        setMemberships([membership(me(), "HERE", "$join")]);
        expect(ringer.state).toBeNull();
        expect(sentRings()).toHaveLength(0);
    });

    it("takes back a ring whose send finished after the user hung up", async () => {
        let finish!: (value: { event_id: string }) => void;
        vi.mocked(client.sendEvent).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
        ringer.start("audio");
        setMemberships([membership(me(), "HERE", "$join")]);
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
        ringer.stop();
        finish({ event_id: "$late" });
        await vi.waitFor(() => expect(client.redactEvent).toHaveBeenCalledWith(room.roomId, "$late"));
    });

    it("stops only for a decline of the current ring, including one that arrived before its send finished", async () => {
        ringer.start("audio");
        setMemberships([membership(me(), "HERE", "$join")]);
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
        vi.advanceTimersByTime(DM_RING_LIFETIME_MS);
        ringer.ringAgain();
        await vi.waitFor(() => expect(sentRings()).toHaveLength(2));
        // A late decline of the first ring does not stop the second.
        client.emit(MatrixEventEvent.Decrypted, decline(OTHER, "$ring1"));
        expect(ringer.state).toBe("ringing");

        // The third ring is declined before its send finishes here.
        let finish!: (value: { event_id: string }) => void;
        vi.mocked(client.sendEvent).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
        vi.advanceTimersByTime(DM_RING_LIFETIME_MS);
        ringer.ringAgain();
        await vi.waitFor(() => expect(sentRings()).toHaveLength(3));
        client.emit(MatrixEventEvent.Decrypted, decline(OTHER, "$early"));
        expect(ringer.state).toBe("ringing");
        finish({ event_id: "$early" });
        await vi.waitFor(() => expect(ringer.state).toBe("decline"));
    });

    it("does not count anyone as missing media while this device's own media is down", () => {
        const leftover = membership(OTHER, "DEAD", "$dead", Date.now() - DM_OLD_MEMBERSHIP_MS);
        session.memberships = [leftover];
        ringer.start("audio");
        ringer.reportWaitingForMedia(new Set([OTHER]));
        vi.advanceTimersByTime(DM_ABSENT_AFTER_OLD_MS - 500);
        ringer.reportWaitingForMedia(null);
        vi.advanceTimersByTime(DM_ABSENT_AFTER_OLD_MS);
        expect(ringer.absent.size).toBe(0);
        // Back up: the wait starts over.
        ringer.reportWaitingForMedia(new Set([OTHER]));
        vi.advanceTimersByTime(DM_ABSENT_AFTER_OLD_MS - 1);
        expect(ringer.absent.size).toBe(0);
        vi.advanceTimersByTime(1);
        expect(ringer.absent).toEqual(new Set([OTHER]));
    });

    it("rings nobody when the user answers a ring, even if the caller has just hung up, until asked", async () => {
        ringer.start("audio", false);
        setMemberships([membership(me(), "HERE", "$join")]);
        expect(ringer.state).toBeNull();
        expect(sentRings()).toHaveLength(0);
        ringer.ringAgain();
        await vi.waitFor(() => expect(sentRings()).toHaveLength(1));
    });

    it("reports a ring that could not be sent as unanswered, so the user can ring again", async () => {
        vi.mocked(client.sendEvent).mockRejectedValueOnce(new Error("offline"));
        ringer.start("audio");
        setMemberships([membership(me(), "HERE", "$join")]);
        await vi.waitFor(() => expect(ringer.state).toBe("timeout"));
    });
});
