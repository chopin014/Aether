/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    ClientEvent,
    TypedEventEmitter,
    type MatrixClient,
    type ReceivedToDeviceMessage,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import {
    controlContent,
    parseControl,
    REMOTE_PLAY_EVENT,
    type ControlBody,
    type ControlMessage,
} from "./RemotePlayProtocol";
import type { Device } from "./RemotePlaySeats";

/** What the control channel needs from the call session: who is in it, and its fast lane. */
export interface ControlSession {
    readonly memberships: readonly { userId: string; deviceId: string }[];
    aetherSendSealed(
        devices: { userId: string; deviceId: string }[],
        eventType: string,
        content: Record<string, unknown>,
    ): Promise<{ userId: string; deviceId: string }[]>;
}

export enum ControlEvent {
    Message = "message",
}

type Events = {
    /** An authentic control message from a device in the call. */
    [ControlEvent.Message]: (message: ControlMessage, from: Device) => void;
};

/** What hosts and guests use of the control channel. */
export interface ControlLink {
    isMember(device: Device): boolean;
    send(to: Device, body: ControlBody): Promise<void>;
    on(event: ControlEvent.Message, listener: Events[ControlEvent.Message]): unknown;
    off(event: ControlEvent.Message, listener: Events[ControlEvent.Message]): unknown;
}

/** Ids of messages already taken, kept this long: longer than any message stays valid. */
const SEEN_TTL_MS = 2 * 60_000;

/**
 * Remote play's control messages between two devices in one call, Olm encrypted.
 *
 * Each message goes through the call's media room when the device is there, which takes tens of milliseconds, and
 * through the homeserver as well, in case the first copy is lost; the second copy is ignored by its id. A message is
 * only taken when Olm proves which device sent it and that device is in this call right now.
 */
export class RemotePlayControl extends TypedEventEmitter<ControlEvent, Events> implements ControlLink {
    private readonly seen = new Map<string, number>();
    private disposed = false;

    public constructor(
        private readonly client: MatrixClient,
        private readonly roomId: string,
        private readonly session: ControlSession,
        private readonly now: () => number = () => Date.now(),
    ) {
        super();
        client.on(ClientEvent.ReceivedToDeviceMessage, this.onToDevice);
    }

    /** Whether a device is in the call now. */
    public isMember(device: Device): boolean {
        return this.session.memberships.some((m) => m.userId === device.userId && m.deviceId === device.deviceId);
    }

    /** Sends a message to one device, by both routes. Resolves once the homeserver has it. */
    public async send(to: Device, body: ControlBody): Promise<void> {
        if (this.disposed) return;
        const devices = [{ userId: to.userId, deviceId: to.deviceId }];
        const content = controlContent(this.roomId, body, this.now());
        // Two separate Olm messages: an Olm message must never be delivered twice.
        this.session
            .aetherSendSealed(devices, REMOTE_PLAY_EVENT, { ...content })
            .catch((error) => logger.warn("Remote play: could not send through the call's media room", error));
        const crypto = this.client.getCrypto();
        if (!crypto) throw new Error("Encryption is not available");
        const batch = await crypto.encryptToDeviceMessages(REMOTE_PLAY_EVENT, devices, content);
        if (batch.batch.length === 0) throw new Error("No encrypted session with that device");
        await this.client.queueToDevice(batch);
    }

    private readonly onToDevice = ({ message, encryptionInfo }: ReceivedToDeviceMessage): void => {
        if (this.disposed || message.type !== REMOTE_PLAY_EVENT) return;
        // Only Olm tells which device sent a message; a plain to-device message has only the server's word.
        if (!encryptionInfo?.senderDevice || encryptionInfo.sender !== message.sender) return;
        const from = { userId: encryptionInfo.sender, deviceId: encryptionInfo.senderDevice };
        if (from.userId === this.client.getUserId() && from.deviceId === this.client.getDeviceId()) return;
        const now = this.now();
        const parsed = parseControl(message.content, now);
        if (!parsed || parsed.room_id !== this.roomId || !this.isMember(from)) return;
        this.forget(now);
        if (this.seen.has(parsed.id)) return;
        this.seen.set(parsed.id, now);
        this.emit(ControlEvent.Message, parsed, from);
    };

    private forget(now: number): void {
        for (const [id, at] of this.seen) {
            if (now - at < SEEN_TTL_MS) break;
            this.seen.delete(id);
        }
    }

    public dispose(): void {
        this.disposed = true;
        this.client.off(ClientEvent.ReceivedToDeviceMessage, this.onToDevice);
        this.removeAllListeners();
    }
}
