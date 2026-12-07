/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { encryptToReachableDevices } from "./encryptToReachableDevices";

/** Like the SDK: the whole call fails when any device in it has no Olm session. */
function crypto(broken: string[]) {
    return {
        encryptToDeviceMessages: vi.fn(
            async (eventType: string, devices: { userId: string; deviceId: string }[], payload: object) => {
                if (devices.some((d) => broken.includes(d.deviceId))) {
                    throw new Error("encryption failed because the device does not have a valid Olm session with us");
                }
                return {
                    eventType: "m.room.encrypted",
                    batch: devices.map((d) => ({ ...d, payload: { wrapped: eventType, payload } })),
                };
            },
        ),
    };
}

const devices = [
    { userId: "@a:x", deviceId: "A1" },
    { userId: "@a:x", deviceId: "A2" },
    { userId: "@b:x", deviceId: "B1" },
    { userId: "@c:x", deviceId: "C1" },
];

describe("encryptToReachableDevices", () => {
    it("encrypts everything in one call when every device can be reached", async () => {
        const api = crypto([]);
        const batch = await encryptToReachableDevices(api, "io.aether.activity", devices, { v: 1 });
        expect(batch.batch.map((b) => b.deviceId)).toEqual(["A1", "A2", "B1", "C1"]);
        expect(api.encryptToDeviceMessages).toHaveBeenCalledTimes(1);
    });

    it("leaves out only a device that cannot be reached", async () => {
        const api = crypto(["A2"]);
        const batch = await encryptToReachableDevices(api, "io.aether.activity", devices, { v: 1 });
        expect(batch.eventType).toBe("m.room.encrypted");
        expect(batch.batch.map((b) => b.deviceId)).toEqual(["A1", "B1", "C1"]);
    });

    it("returns nothing, without throwing, when no device can be reached", async () => {
        const api = crypto(["A1", "A2", "B1", "C1"]);
        const batch = await encryptToReachableDevices(api, "io.aether.activity", devices, { v: 1 });
        expect(batch.batch).toEqual([]);
        expect(await encryptToReachableDevices(api, "io.aether.activity", [], { v: 1 })).toEqual({
            eventType: "m.room.encrypted",
            batch: [],
        });
    });
});
