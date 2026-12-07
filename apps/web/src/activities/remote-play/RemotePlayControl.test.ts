/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
    ClientEvent,
    TypedEventEmitter,
    type MatrixClient,
    type ReceivedToDeviceMessage,
} from "matrix-js-sdk/src/matrix";

import { ControlEvent, RemotePlayControl, type ControlSession } from "./RemotePlayControl";
import { controlContent, REMOTE_PLAY_EVENT, type ControlMessage } from "./RemotePlayProtocol";
import type { Device } from "./RemotePlaySeats";

const ROOM = "!call:example.org";
const bob = { userId: "@bob:example.org", deviceId: "BOB" };
const NOW = 1_700_000_000_000;

class FakeClient extends TypedEventEmitter<ClientEvent.ReceivedToDeviceMessage, any> {
    public readonly crypto = {
        encryptToDeviceMessages: vi.fn(async (_type: string, devices: unknown[], content: unknown) => ({
            eventType: "m.room.encrypted",
            batch: devices.map((device) => ({ ...(device as object), payload: content })),
        })),
    };
    public readonly queueToDevice = vi.fn(async () => {});
    public getCrypto = (): unknown => this.crypto;
    public getUserId = (): string => "@alice:example.org";
    public getDeviceId = (): string => "ALICE";
}

function received(content: Record<string, unknown>, sender = bob, encrypted = true): ReceivedToDeviceMessage {
    return {
        message: { type: REMOTE_PLAY_EVENT, sender: sender.userId, content },
        encryptionInfo: encrypted
            ? { sender: sender.userId, senderDevice: sender.deviceId, senderVerified: false }
            : null,
    } as unknown as ReceivedToDeviceMessage;
}

const request = (): Record<string, unknown> =>
    controlContent(ROOM, { op: "request", session: "session0001", request_id: "request0001" }, NOW);

describe("RemotePlayControl", () => {
    let client: FakeClient;
    let session: ControlSession & { aetherSendSealed: ReturnType<typeof vi.fn> };
    let control: RemotePlayControl;
    let messages: Mock<(message: ControlMessage, from: Device) => void>;

    beforeEach(() => {
        client = new FakeClient();
        session = {
            memberships: [bob, { userId: "@alice:example.org", deviceId: "ALICE" }],
            aetherSendSealed: vi.fn(async () => []),
        };
        control = new RemotePlayControl(client as unknown as MatrixClient, ROOM, session, () => NOW);
        messages = vi.fn<(message: ControlMessage, from: Device) => void>();
        control.on(ControlEvent.Message, messages);
    });

    it("takes an Olm message from a device in the call, once", () => {
        const content = request();
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(content));
        // The copy that came the other way is ignored.
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(content));
        expect(messages).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ op: "request" }), bob);
    });

    it("ignores messages Olm does not vouch for", () => {
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(request(), bob, false));
        const forged = received(request());
        (forged.encryptionInfo as { sender: string }).sender = "@mallory:example.org";
        client.emit(ClientEvent.ReceivedToDeviceMessage, forged);
        expect(messages).not.toHaveBeenCalled();
    });

    it("ignores devices outside the call, other rooms and old messages", () => {
        client.emit(
            ClientEvent.ReceivedToDeviceMessage,
            received(request(), { userId: "@bob:example.org", deviceId: "OTHER" }),
        );
        client.emit(ClientEvent.ReceivedToDeviceMessage, received({ ...request(), room_id: "!other:example.org" }));
        client.emit(ClientEvent.ReceivedToDeviceMessage, received({ ...request(), ts: NOW - 120_000 }));
        expect(messages).not.toHaveBeenCalled();
    });

    it("sends by the call's media room and the homeserver, as separate Olm messages", async () => {
        await control.send(bob, { op: "deny", session: "session0001", request_id: "request0001", reason: "full" });
        expect(session.aetherSendSealed).toHaveBeenCalledWith(
            [bob],
            REMOTE_PLAY_EVENT,
            expect.objectContaining({ op: "deny", room_id: ROOM }),
        );
        expect(client.crypto.encryptToDeviceMessages).toHaveBeenCalledWith(
            REMOTE_PLAY_EVENT,
            [bob],
            expect.objectContaining({ op: "deny" }),
        );
        expect(client.queueToDevice).toHaveBeenCalledOnce();
    });

    it("fails when it cannot encrypt for the device", async () => {
        client.crypto.encryptToDeviceMessages.mockResolvedValueOnce({ eventType: "m.room.encrypted", batch: [] });
        await expect(
            control.send(bob, { op: "cancel", session: "session0001", request_id: "request0001" }),
        ).rejects.toThrow();
    });

    it("stops listening when disposed", () => {
        control.dispose();
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(request()));
        expect(messages).not.toHaveBeenCalled();
    });
});
