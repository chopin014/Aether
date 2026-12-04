/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { isNewAccount } from "./isNewAccount";

function room(membership: string, tags: Record<string, object> = {}): Room {
    return { getMyMembership: () => membership, tags } as unknown as Room;
}

function client(rooms: Room[]): MatrixClient {
    return { getRooms: () => rooms } as unknown as MatrixClient;
}

describe("isNewAccount", () => {
    it("is new with no rooms, or only invites", () => {
        expect(isNewAccount(client([]))).toBe(true);
        expect(isNewAccount(client([room(KnownMembership.Invite)]))).toBe(true);
    });

    it("is still new when the only room is the server's notices", () => {
        expect(isNewAccount(client([room(KnownMembership.Join, { "m.server_notice": {} })]))).toBe(true);
    });

    it("isn't new once it has joined a room of its own", () => {
        expect(
            isNewAccount(client([room(KnownMembership.Join, { "m.server_notice": {} }), room(KnownMembership.Join)])),
        ).toBe(false);
    });
});
