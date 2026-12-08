import { describe, expect, it } from "vitest";

import {
    controlContent,
    defaultPermissions,
    encodeOffer,
    parseControl,
    parseOffer,
    randomBase64,
    randomId,
    REMOTE_PLAY_OFFER,
} from "./RemotePlayProtocol";
import { MAX_SDP_LENGTH } from "./RemotePlayStream";

const NOW = 1_800_000_000_000;
const ROOM = "!call:example.org";

describe("RemotePlayProtocol", () => {
    it("round-trips every control message", () => {
        const session = randomId();
        const grantId = randomBase64(16);
        const bodies = [
            { op: "request", session, request_id: randomId(), control: false },
            { op: "request", session, request_id: randomId(), control: true, pad_type: "dualshock4" },
            { op: "cancel", session, request_id: randomId() },
            {
                op: "grant",
                session,
                request_id: randomId(),
                grant_id: grantId,
                secret: randomBase64(32),
                seat: 2,
                control: true,
                pad_type: "dualshock4",
            },
            { op: "deny", session, request_id: randomId(), reason: "full" },
            { op: "revoke", session, grant_id: grantId, reason: "removed" },
            { op: "revoke", session, grant_id: grantId, reason: "reclaimed" },
            { op: "leave", session, grant_id: grantId },
            { op: "stream", session, grant_id: grantId, sdp_type: "offer", sdp: "v=0\r\n" },
            { op: "stream", session, grant_id: grantId, sdp_type: "answer", sdp: "v=0\r\n" },
        ] as const;
        for (const body of bodies) {
            const content = controlContent(ROOM, body, NOW);
            expect(parseControl(JSON.parse(JSON.stringify(content)), NOW)).toEqual({
                ...body,
                id: content.id,
                ts: NOW,
                room_id: ROOM,
            });
        }
    });

    it("reads a default or unknown controller type without rejecting the request", () => {
        const request = controlContent(ROOM, { op: "request", session: randomId(), request_id: randomId() }, NOW);
        expect(parseControl(request, NOW)).not.toHaveProperty("pad_type");
        expect(parseControl({ ...request, pad_type: "future-pad" }, NOW)).not.toHaveProperty("pad_type");
        expect(parseControl({ ...request, pad_type: "xbox360" }, NOW)).toMatchObject({ pad_type: "xbox360" });
    });

    it("validates permission revisions and caps escaped clipboard text", () => {
        const session = randomId();
        const grant_id = randomBase64(16);
        const permissions = { ...defaultPermissions(), controller: false, mouse: true };
        const change = controlContent(ROOM, { op: "permissions", session, grant_id, revision: 2, permissions }, NOW);
        expect(parseControl(change, NOW)).toMatchObject({ permissions, revision: 2 });
        expect(parseControl({ ...change, revision: 0 }, NOW)).toBeNull();
        expect(parseControl({ ...change, revision: 1.2 }, NOW)).toBeNull();
        expect(parseControl({ ...change, revision: 2 ** 32 }, NOW)).toBeNull();
        expect(parseControl({ ...change, permissions: { ...permissions, keyboard: "true" } }, NOW)).toBeNull();
        expect(parseControl({ ...change, permissions: {} }, NOW)).toBeNull();
        expect(parseControl(change, NOW + 61_000)).toBeNull();

        const copy = controlContent(
            ROOM,
            { op: "clipboard", session, grant_id, revision: 2, sequence: 1, text: "" },
            NOW,
        );
        expect(parseControl(copy, NOW)).toMatchObject({ op: "clipboard", text: "" });
        expect(parseControl({ ...copy, text: "é".repeat(8192) }, NOW)).not.toBeNull();
        expect(parseControl({ ...copy, text: "é".repeat(8193) }, NOW)).toBeNull();
        expect(parseControl({ ...copy, text: "\u0000".repeat(3000) }, NOW)).toBeNull();
        expect(parseControl({ ...copy, text: null }, NOW)).toBeNull();
        expect(parseControl({ ...copy, sequence: 0 }, NOW)).toBeNull();
        expect(parseControl({ ...copy, grant_id: randomBase64(15) }, NOW)).toBeNull();
    });

    it("reads requests and grants from apps without control as asking and giving none", () => {
        const session = randomId();
        const request = controlContent(ROOM, { op: "request", session, request_id: randomId() }, NOW);
        delete request.control;
        expect(parseControl(request, NOW)).toMatchObject({ op: "request", control: false });
        // Only a real true counts.
        expect(parseControl({ ...request, control: "yes" }, NOW)).toMatchObject({ control: false });
        const grant = controlContent(
            ROOM,
            {
                op: "grant",
                session,
                request_id: randomId(),
                grant_id: randomBase64(16),
                secret: randomBase64(32),
                seat: 3,
            },
            NOW,
        );
        expect(parseControl(grant, NOW)).toMatchObject({ op: "grant", control: false });
    });

    it("rejects old, future, malformed and foreign messages", () => {
        const session = randomId();
        const ok = controlContent(ROOM, { op: "request", session, request_id: randomId() }, NOW);
        expect(parseControl(ok, NOW + 61_000)).toBeNull();
        expect(parseControl(ok, NOW - 61_000)).toBeNull();
        expect(parseControl({ ...ok, v: 2 }, NOW)).toBeNull();
        expect(parseControl({ ...ok, op: "take_over" }, NOW)).toBeNull();
        expect(parseControl({ ...ok, request_id: "short" }, NOW)).toBeNull();
        expect(parseControl({ ...ok, session: "has spaces in it" }, NOW)).toBeNull();
        expect(parseControl({ ...ok, room_id: "" }, NOW)).toBeNull();
        expect(parseControl(null, NOW)).toBeNull();
        expect(parseControl("request", NOW)).toBeNull();
    });

    it("takes a direct connection's description only for a grant, and only of a sane size", () => {
        const stream = controlContent(
            ROOM,
            { op: "stream", session: randomId(), grant_id: randomBase64(16), sdp_type: "offer", sdp: "v=0\r\n" },
            NOW,
        );
        expect(parseControl(stream, NOW)).toMatchObject({ op: "stream", sdp_type: "offer" });
        expect(parseControl({ ...stream, sdp_type: "pranswer" }, NOW)).toBeNull();
        expect(parseControl({ ...stream, sdp: "" }, NOW)).toBeNull();
        expect(parseControl({ ...stream, sdp: 42 }, NOW)).toBeNull();
        expect(parseControl({ ...stream, sdp: "x".repeat(MAX_SDP_LENGTH + 1) }, NOW)).toBeNull();
        expect(parseControl({ ...stream, sdp: "x".repeat(MAX_SDP_LENGTH) }, NOW)).not.toBeNull();
        // A restart is an offer's flag; anything but true, or on an answer, is dropped.
        expect(parseControl({ ...stream, restart: true }, NOW)).toMatchObject({ restart: true });
        expect(parseControl({ ...stream, restart: "yes" }, NOW)).not.toHaveProperty("restart");
        expect(parseControl({ ...stream, sdp_type: "answer", restart: true }, NOW)).not.toHaveProperty("restart");
        expect(parseControl({ ...stream, grant_id: randomBase64(15) }, NOW)).toBeNull();
    });

    it("insists on exact grant sizes and real seats", () => {
        const session = randomId();
        const grant = controlContent(
            ROOM,
            {
                op: "grant",
                session,
                request_id: randomId(),
                grant_id: randomBase64(16),
                secret: randomBase64(32),
                seat: 2,
            },
            NOW,
        );
        expect(parseControl(grant, NOW)).not.toBeNull();
        expect(parseControl({ ...grant, secret: randomBase64(16) }, NOW)).toBeNull();
        expect(parseControl({ ...grant, grant_id: randomBase64(15) }, NOW)).toBeNull();
        expect(parseControl({ ...grant, secret: "not base64!" }, NOW)).toBeNull();
        expect(parseControl({ ...grant, seat: 1 }, NOW)).toBeNull();
        expect(parseControl({ ...grant, seat: 5 }, NOW)).toBeNull();
        expect(parseControl({ ...grant, seat: 2.5 }, NOW)).toBeNull();
    });

    it("round-trips announcements and rejects malformed ones", () => {
        const offer = {
            session: randomId(),
            open: true,
            seats: 4,
            players: [{ seat: 2, user_id: "@bob:example.org", device_id: "BOBDEVICE" }],
            control: true,
        };
        expect(parseOffer(encodeOffer(offer))).toEqual({ ...offer, type: REMOTE_PLAY_OFFER, v: 1 });
        const { control: _, ...older } = offer;
        expect(parseOffer(encodeOffer(older))).toMatchObject({ control: false });

        const bad = (patch: Record<string, unknown>): Uint8Array =>
            new TextEncoder().encode(JSON.stringify({ ...offer, type: REMOTE_PLAY_OFFER, v: 1, ...patch }));
        expect(parseOffer(bad({ seats: 5 }))).toBeNull();
        expect(parseOffer(bad({ seats: 1 }))).toBeNull();
        expect(parseOffer(bad({ players: [{ seat: 3, user_id: "@a:b", device_id: "D" }], seats: 2 }))).toBeNull();
        expect(
            parseOffer(
                bad({
                    players: [
                        { seat: 2, user_id: "@a:b", device_id: "D" },
                        { seat: 2, user_id: "@c:d", device_id: "E" },
                    ],
                }),
            ),
        ).toBeNull();
        expect(parseOffer(bad({ type: "io.aether.watch.state" }))).toBeNull();
        expect(parseOffer(new TextEncoder().encode("{"))).toBeNull();
        expect(parseOffer(new Uint8Array(5000))).toBeNull();
    });
});
