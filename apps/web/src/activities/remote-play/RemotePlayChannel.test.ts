/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { GRANT_ID_BYTES, GRANT_SECRET_BYTES, grantTagOf, PacketKind, RemotePlayChannel } from "./RemotePlayChannel";
import { NEUTRAL_PAD, PadButton } from "./RemotePlayPad";

const random = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));

async function pair(): Promise<{ host: RemotePlayChannel; guest: RemotePlayChannel; grantId: Uint8Array }> {
    const grantId = random(GRANT_ID_BYTES);
    const secret = random(GRANT_SECRET_BYTES);
    const [host, guest] = await Promise.all([
        RemotePlayChannel.create("host", grantId, secret),
        RemotePlayChannel.create("guest", grantId, secret),
    ]);
    return { host, guest, grantId };
}

const pressA = { sentAt: 1234, state: { ...NEUTRAL_PAD, buttons: PadButton.A, lx: -200 } };

describe("RemotePlayChannel", () => {
    it("carries a state from guest to host and an acknowledgement back", async () => {
        const { host, guest } = await pair();
        const packet = await guest.sealPad(pressA);
        expect(packet.byteLength).toBeLessThanOrEqual(64);
        expect(await host.open(packet)).toEqual({ kind: PacketKind.PadState, seq: 1, pad: pressA });

        const ack = await host.sealAck({ seq: 1, echo: 1234, held: 2, status: "applying" });
        expect(await guest.open(ack)).toEqual({
            kind: PacketKind.Ack,
            seq: 1,
            ack: { seq: 1, echo: 1234, held: 2, status: "applying" },
        });
    });

    it("drops replays and anything older than the newest packet", async () => {
        const { host, guest } = await pair();
        const first = await guest.sealPad(pressA);
        const second = await guest.sealPad({ ...pressA, sentAt: 1240 });
        expect(await host.open(second)).not.toBeNull();
        expect(await host.open(first)).toBeNull();
        expect(await host.open(second)).toBeNull();
    });

    it("rejects packets from another grant, the wrong direction or tampered bytes", async () => {
        const { host, guest } = await pair();
        const other = await pair();
        expect(await host.open(await other.guest.sealPad(pressA))).toBeNull();

        // A host's own packets are no input.
        await expect(host.sealPad(pressA)).rejects.toThrow();
        const ack = await host.sealAck({ seq: 0, echo: 0, held: 0, status: "applying" });
        expect(await host.open(ack)).toBeNull();

        const packet = await guest.sealPad(pressA);
        for (const index of [1, 5, 12, packet.byteLength - 1]) {
            const tampered = packet.slice();
            tampered[index] ^= 0x01;
            expect(await host.open(tampered)).toBeNull();
        }
        expect(await host.open(packet)).not.toBeNull();
    });

    it("keeps directions apart: a guest cannot open its own packets", async () => {
        const { guest } = await pair();
        expect(await guest.open(await guest.sealPad(pressA))).toBeNull();
    });

    it("finds the grant from the header and refuses oversized packets", async () => {
        const { guest, grantId } = await pair();
        const packet = await guest.sealPad(pressA);
        expect(grantTagOf(packet)).toBe(guest.tag);
        expect(guest.tag).toHaveLength(16);
        expect(grantTagOf(new Uint8Array(200))).toBeNull();
        expect(grantTagOf(packet.subarray(0, 20))).toBeNull();
        await expect(
            RemotePlayChannel.create("host", grantId.subarray(1), random(GRANT_SECRET_BYTES)),
        ).rejects.toThrow();
    });

    it("refuses a sealed acknowledgement of the wrong length", async () => {
        const { host, guest } = await pair();
        // A host with the grant secret could seal any plaintext; the guest must not read past a short one.
        const seal = (host as unknown as { seal(kind: PacketKind, plaintext: Uint8Array): Promise<Uint8Array> }).seal;
        const short = await seal.call(host, PacketKind.Ack, new Uint8Array(4));
        await expect(guest.open(short)).resolves.toBeNull();
    });
});
