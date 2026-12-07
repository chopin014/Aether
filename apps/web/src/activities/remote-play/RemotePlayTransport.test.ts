/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { Routes, type RoutedMembership } from "./RemotePlayTransport";

describe("Routes", () => {
    const memberships: RoutedMembership[] = [
        { userId: "@bob:example.org", deviceId: "BOB", backendIdentities: ["bob-media-1"] },
        { userId: "@carol:example.org", deviceId: "CAROL" },
    ];
    const routes = new Routes(() => memberships);

    it("maps media identities to devices and back", () => {
        expect(routes.deviceOf("bob-media-1")).toEqual({ userId: "@bob:example.org", deviceId: "BOB" });
        expect(routes.identityOf({ userId: "@bob:example.org", deviceId: "BOB" })).toBe("bob-media-1");
        // Older memberships use the user and device as their identity.
        expect(routes.deviceOf("@carol:example.org:CAROL")).toEqual({
            userId: "@carol:example.org",
            deviceId: "CAROL",
        });
    });

    it("uses the derived identity, not the user and device, for newer memberships", () => {
        expect(routes.deviceOf("@bob:example.org:BOB")).toBeUndefined();
    });

    it("picks the identity connected to the media room", () => {
        const both: RoutedMembership[] = [
            { userId: "@bob:example.org", deviceId: "BOB", backendIdentities: ["bob-derived", "@bob:example.org:BOB"] },
        ];
        const bob = { userId: "@bob:example.org", deviceId: "BOB" };
        expect(new Routes(() => both).identityOf(bob)).toBe("bob-derived");
        expect(
            new Routes(
                () => both,
                () => ["@bob:example.org:BOB"],
            ).identityOf(bob),
        ).toBe("@bob:example.org:BOB");
        expect(new Routes(() => both).deviceOf("@bob:example.org:BOB")).toEqual(bob);
    });

    it("knows nobody outside the call", () => {
        expect(routes.identityOf({ userId: "@bob:example.org", deviceId: "PHONE" })).toBeUndefined();
        expect(routes.deviceOf("someone-else")).toBeUndefined();
    });

    it("trusts an identity only when exactly one membership has it", () => {
        const clash = new Routes(() => [
            ...memberships,
            { userId: "@mallory:example.org", deviceId: "MAL", backendIdentities: ["bob-media-1"] },
        ]);
        expect(clash.deviceOf("bob-media-1")).toBeUndefined();
    });
});
