/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventType } from "matrix-js-sdk/src/matrix";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

const logger = rootLogger.getChild("encryptToReachableDevices");

type ToDeviceBatch = Awaited<ReturnType<CryptoApi["encryptToDeviceMessages"]>>;
type ToDevicePayload = Parameters<CryptoApi["encryptToDeviceMessages"]>[2];

interface Target {
    userId: string;
    deviceId: string;
}

/**
 * Encrypt a to-device message for every device that can be reached. The SDK fails the whole batch when one device has
 * no Olm session (such as an old device that ran out of one-time keys), so on a failure the batch is tried again per
 * person, then per device: one broken device only loses its own copy. Devices that cannot be reached are left out.
 */
export async function encryptToReachableDevices(
    crypto: Pick<CryptoApi, "encryptToDeviceMessages">,
    eventType: string,
    devices: Target[],
    payload: ToDevicePayload,
): Promise<ToDeviceBatch> {
    const empty: ToDeviceBatch = { eventType: EventType.RoomMessageEncrypted, batch: [] };
    if (devices.length === 0) return empty;
    try {
        return await crypto.encryptToDeviceMessages(eventType, devices, payload);
    } catch (e) {
        if (devices.length === 1) {
            logger.warn(`Cannot encrypt for ${devices[0].userId}:${devices[0].deviceId}`, e);
            return empty;
        }
    }
    const byUser = new Map<string, Target[]>();
    for (const device of devices) byUser.set(device.userId, [...(byUser.get(device.userId) ?? []), device]);
    // Several people: try each person on their own. One person: each of their devices on its own.
    const parts = byUser.size > 1 ? [...byUser.values()] : devices.map((device) => [device]);
    const batches = [];
    // One part at a time, so a large audience does not start hundreds of key claims at once.
    for (const part of parts) batches.push(await encryptToReachableDevices(crypto, eventType, part, payload));
    return {
        eventType: batches.find((b) => b.batch.length)?.eventType ?? empty.eventType,
        batch: batches.flatMap((b) => b.batch),
    };
}
