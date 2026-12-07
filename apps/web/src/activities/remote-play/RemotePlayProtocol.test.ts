/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import {
    controlContent,
    encodeOffer,
    isToHost,
    parseControl,
    parseOffer,
    randomBase64,
    randomId,
    REMOTE_PLAY_OFFER,
} from "./RemotePlayProtocol";

const NOW = 1_800_000_000_000;
const ROOM = "!call:example.org";

describe("RemotePlayProtocol", () => {
    it("round-trips every control message", () => {
        const session = randomId();
        const grantId = randomBase64(16);
        const bodies = [
            { op: "request", session, request_id: randomId() },
            { op: "cancel", session, request_id: randomId() },
            { op: "grant", session, request_id: randomId(), grant_id: grantId, secret: randomBase64(32), seat: 2 },
            { op: "deny", session, request_id: randomId(), reason: "full" },
            { op: "revoke", session, grant_id: grantId, reason: "removed" },
            { op: "leave", session, grant_id: grantId },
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

    it("tells which side takes a message", () => {
        const session = randomId();
        const request = parseControl(
            controlContent(ROOM, { op: "request", session, request_id: randomId() }, NOW),
            NOW,
        );
        const deny = parseControl(
            controlContent(ROOM, { op: "deny", session, request_id: randomId(), reason: "declined" }, NOW),
            NOW,
        );
        expect(isToHost(request!)).toBe(true);
        expect(isToHost(deny!)).toBe(false);
    });

    it("round-trips announcements and rejects malformed ones", () => {
        const offer = {
            session: randomId(),
            open: true,
            seats: 4,
            players: [{ seat: 2, user_id: "@bob:example.org", device_id: "BOBDEVICE" }],
        };
        expect(parseOffer(encodeOffer(offer))).toEqual({ ...offer, type: REMOTE_PLAY_OFFER, v: 1 });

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
