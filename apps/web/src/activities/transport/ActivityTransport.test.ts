/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ClientEvent, RoomMemberEvent } from "matrix-js-sdk/src/matrix";
import { CryptoEvent } from "matrix-js-sdk/src/crypto-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type FakeRoomSpec, makeFakeClient, makeFakeCrypto } from "../../test/test-utils/aetherPresence";
import { DEFAULT_ACTIVITY_PRIVACY, type ActivityPrivacy } from "../presence/ActivityPrivacy";
import { ActivityKind, type RecentActivityEntry, type UserActivity } from "../presence/UserActivity";
import { selectActivityRecipients } from "./activityRecipients";
import { ActivityTransport } from "./ActivityTransport";
import { ACTIVITY_EVENT_TYPE, ACTIVITY_TTL_MS, parseActivityContent } from "./activityWire";

const ME = "@me:example.org";
const FRIEND = "@friend:example.org";
const MEMBER = "@member:example.org";
const STRANGER = "@stranger:example.org";

const rooms = [
    { id: "!dm", members: [ME, FRIEND] },
    { id: "!space", members: [ME, FRIEND, MEMBER], space: true },
    { id: "!huge", members: [ME, ...Array.from({ length: 300 }, (_, i) => `@big${i}:example.org`)], space: true },
];

const factorio: UserActivity = {
    id: "detected:Q16972008:1",
    kind: ActivityKind.Playing,
    name: "Factorio",
    details: "Building the main bus",
    startedAt: 1000,
    origin: "rich-presence",
    join: { kind: "url", url: "steam://joinlobby/427520/1" },
    updatedAt: 1000,
    expiresAt: 999_999,
};

/** A received to-device message as the SDK reports it; `from` is the sender the encryption vouches for. */
function received(sender: string, content: unknown, { encrypted = true, from = sender } = {}) {
    return {
        message: { type: ACTIVITY_EVENT_TYPE, sender, content },
        encryptionInfo: encrypted
            ? { sender: from, senderDevice: "DEV", senderCurve25519KeyBase64: "key", senderVerified: false }
            : null,
    };
}

describe("selectActivityRecipients", () => {
    it("sends to friends and members of small Spaces, never big ones, hidden people or anyone when off", () => {
        const client = makeFakeClient({ direct: { [FRIEND]: ["!dm"] }, rooms });
        const recipients = selectActivityRecipients(client, DEFAULT_ACTIVITY_PRIVACY);
        expect(recipients.map((r) => [r.userId, r.viewer.relation])).toEqual([
            [FRIEND, "friend"],
            [MEMBER, "space-member"],
        ]);
        expect(
            selectActivityRecipients(client, { ...DEFAULT_ACTIVITY_PRIVACY, hiddenFrom: [MEMBER] }).map(
                (r) => r.userId,
            ),
        ).toEqual([FRIEND]);
        expect(
            selectActivityRecipients(client, { ...DEFAULT_ACTIVITY_PRIVACY, audience: "friends" }).map((r) => r.userId),
        ).toEqual([FRIEND]);
        expect(selectActivityRecipients(client, { ...DEFAULT_ACTIVITY_PRIVACY, sharing: false })).toEqual([]);
        const withHuge = selectActivityRecipients(client, {
            ...DEFAULT_ACTIVITY_PRIVACY,
            spaceOverrides: { "!huge": true },
        });
        expect(withHuge).toHaveLength(302);
    });

    it("does not count someone who left the DM as a friend", () => {
        const client = makeFakeClient({
            direct: { [FRIEND]: ["!dm"] },
            rooms: [{ id: "!dm", members: [ME], left: [FRIEND] }],
        });
        expect(selectActivityRecipients(client, DEFAULT_ACTIVITY_PRIVACY)).toEqual([]);
    });
});

describe("ActivityTransport", () => {
    let privacy: ActivityPrivacy;
    let local: UserActivity[];
    let recent: RecentActivityEntry[];
    let now: number;

    beforeEach(() => {
        vi.useFakeTimers();
        privacy = { ...DEFAULT_ACTIVITY_PRIVACY };
        local = [factorio];
        recent = [];
        now = 10_000;
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    function setup({
        crypto = makeFakeCrypto(),
        roomSpecs = rooms,
        onlySignedDevices = false,
        storage = memoryStorage(),
    }: {
        crypto?: ReturnType<typeof makeFakeCrypto>;
        roomSpecs?: FakeRoomSpec[];
        onlySignedDevices?: boolean;
        storage?: Pick<Storage, "getItem" | "setItem">;
    } = {}) {
        const client = makeFakeClient({ direct: { [FRIEND]: ["!dm"] }, rooms: roomSpecs, crypto });
        const onRemoteChange = vi.fn();
        const transport = new ActivityTransport({
            client,
            getPrivacy: () => privacy,
            getLocal: () => local,
            getRecent: () => recent,
            onRemoteChange,
            onlySignedDevices: () => onlySignedDevices,
            now: () => now,
            storage,
        });
        return { client, crypto, transport, onRemoteChange, storage };
    }

    async function flush(): Promise<void> {
        await vi.advanceTimersByTimeAsync(2000);
    }

    it("encrypts what each person may see, once per distinct content", async () => {
        const { crypto, client, transport } = setup();
        transport.start();
        await flush();
        // The friend may not use the join link without asking (default), so both get "ask"; one batch.
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalledTimes(1);
        const [type, devices, payload] = crypto.encryptToDeviceMessages.mock.calls[0];
        expect(type).toBe(ACTIVITY_EVENT_TYPE);
        expect(devices.map((d) => d.userId).sort()).toEqual([FRIEND, MEMBER]);
        expect(payload).toMatchObject({ activities: [{ name: "Factorio", join: { kind: "ask" } }] });
        // Sent at once, not through the client's lasting to-device queue.
        expect(client.sendToDevice).toHaveBeenCalledTimes(1);
        expect(client.queueToDevice).not.toHaveBeenCalled();

        // Friends may now join directly: they get the link, Space members still ask; two batches.
        privacy = { ...privacy, friendsJoinWithoutAsking: true };
        transport.update();
        await flush();
        const calls = crypto.encryptToDeviceMessages.mock.calls.slice(1);
        expect(calls).toHaveLength(1);
        expect(calls[0][1].map((d) => d.userId)).toEqual([FRIEND]);
        expect(calls[0][2]).toMatchObject({ activities: [{ join: { kind: "url" } }] });
        await transport.stop();
    });

    it("still reaches everyone else when one device cannot be encrypted for, and retries that person later", async () => {
        const crypto = makeFakeCrypto({ [FRIEND]: ["F1"], [MEMBER]: ["M1"] });
        const encrypt = crypto.encryptToDeviceMessages.getMockImplementation()!;
        let broken = true;
        // Like the SDK: one device without an Olm session fails the whole call.
        crypto.encryptToDeviceMessages.mockImplementation(async (type, devices, payload) => {
            if (broken && devices.some((d) => d.deviceId === "F1")) throw new Error("no valid Olm session");
            return encrypt(type, devices, payload);
        });
        const { client, transport } = setup({ crypto });
        const reached = (): string[] => vi.mocked(client.sendToDevice).mock.calls.flatMap(([, map]) => [...map.keys()]);
        transport.start();
        await flush();
        expect(reached()).toEqual([MEMBER]);

        // Nothing changed for the Space member, so the next update goes only to the friend who missed it.
        broken = false;
        transport.update();
        await flush();
        expect(reached()).toEqual([MEMBER, FRIEND]);
        await transport.stop();
    });

    it("sends the activity again to someone who signs in on a new device, without waiting for the heartbeat", async () => {
        const devices: Record<string, string[]> = { [FRIEND]: ["F1"], [MEMBER]: ["M1"] };
        const { client, crypto, transport } = setup({ crypto: makeFakeCrypto(devices) });
        transport.start();
        await flush();
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalledTimes(1);

        devices[FRIEND] = ["F1", "F2"];
        client.emit(CryptoEvent.DevicesUpdated, [FRIEND, STRANGER], false);
        await flush();
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalledTimes(2);
        const [, sentTo, payload] = crypto.encryptToDeviceMessages.mock.calls[1];
        expect(sentTo.map((d) => d.deviceId)).toEqual(["F1", "F2"]);
        expect(payload).toMatchObject({ activities: [{ name: "Factorio" }] });

        // Once is enough: with nothing else changed, the next update sends nothing.
        transport.update();
        await flush();
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalledTimes(2);
        await transport.stop();

        client.emit(CryptoEvent.DevicesUpdated, [FRIEND], false);
        await flush();
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalledTimes(3); // only the clear sent on stop
    });

    it("sends the activity to the new device of someone none of whose devices could be reached", async () => {
        const devices: Record<string, string[]> = { [FRIEND]: ["DEAD"], [MEMBER]: ["M1"] };
        const crypto = makeFakeCrypto(devices);
        const encrypt = crypto.encryptToDeviceMessages.getMockImplementation()!;
        crypto.encryptToDeviceMessages.mockImplementation(async (type, targets, payload) => {
            if (targets.some((d) => d.deviceId === "DEAD")) throw new Error("no valid Olm session");
            return encrypt(type, targets, payload);
        });
        const { client, transport } = setup({ crypto });
        transport.start();
        await flush();
        devices[FRIEND] = ["DEAD", "NEW"];
        client.emit(CryptoEvent.DevicesUpdated, [FRIEND], false);
        await flush();
        const reached = vi
            .mocked(client.sendToDevice)
            .mock.calls.flatMap(([, map]) => [...(map.get(FRIEND)?.keys() ?? [])]);
        expect(reached).toEqual(["NEW"]);
        await transport.stop();
    });

    it("sends nothing again when nothing changed, and clears people who may no longer see it", async () => {
        const { crypto, transport } = setup();
        transport.start();
        await flush();
        transport.update();
        await flush();
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalledTimes(1);

        privacy = { ...privacy, hiddenFrom: [MEMBER] };
        transport.update();
        await flush();
        const last = crypto.encryptToDeviceMessages.mock.calls.at(-1)!;
        expect(last[1].map((d) => d.userId)).toEqual([MEMBER]);
        expect(last[2]).toMatchObject({ activities: [] });
        await transport.stop();
    });

    it("tells everyone who could see the activity when it stops", async () => {
        const { crypto, transport } = setup();
        transport.start();
        await flush();
        await transport.stop();
        const last = crypto.encryptToDeviceMessages.mock.calls.at(-1)!;
        expect(last[1].map((d) => d.userId).sort()).toEqual([FRIEND, MEMBER]);
        expect(last[2]).toMatchObject({ activities: [] });
    });

    it("sends recent activity only to people allowed to see it, even while nothing is played", async () => {
        local = [];
        recent = [
            { id: "r1", kind: ActivityKind.Playing, name: "Hades", lastSeenAt: 5000, badges: [{ kind: "new-player" }] },
        ];
        const { crypto, transport } = setup();
        transport.start();
        await flush();
        expect(crypto.encryptToDeviceMessages).toHaveBeenCalledTimes(1);
        const [, devices, payload] = crypto.encryptToDeviceMessages.mock.calls[0];
        expect(devices.map((d) => d.userId)).toEqual([FRIEND]);
        expect(payload).toMatchObject({ activities: [], recent: [{ name: "Hades" }] });
        await transport.stop();
    });

    it("keeps encrypted activity from known people until it expires, and ignores everything else", () => {
        const { client, transport, onRemoteChange } = setup({
            roomSpecs: [...rooms, { id: "!public", members: [ME, STRANGER] }],
        });
        transport.start();
        const content = {
            v: 1,
            ts: now,
            ttl_ms: 60 * 60 * 1000,
            activities: [{ id: "a", kind: 0, name: "Hades", origin: "detected" }],
        };
        // Someone who only shares an ordinary room, a message in clear, and one whose encryption names another user.
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(STRANGER, content));
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(FRIEND, content, { encrypted: false }));
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(FRIEND, content, { from: STRANGER }));
        expect(onRemoteChange).not.toHaveBeenCalled();

        client.emit(ClientEvent.ReceivedToDeviceMessage, received(FRIEND, content));
        expect(onRemoteChange).toHaveBeenCalledWith(FRIEND);
        expect(transport.getActivities(FRIEND)).toEqual([
            { id: "a", kind: 0, name: "Hades", origin: "detected", updatedAt: now, expiresAt: now + ACTIVITY_TTL_MS },
        ]);
        expect(transport.getActiveUserIds()).toEqual([FRIEND]);
        now += ACTIVITY_TTL_MS + 1;
        expect(transport.getActivities(FRIEND)).toEqual([]);
        expect(transport.getActiveUserIds()).toEqual([]);
        void transport.stop();
    });

    it("brings back received activity after a reload, until it expires", async () => {
        const first = setup();
        first.transport.start();
        first.client.emit(
            ClientEvent.ReceivedToDeviceMessage,
            received(FRIEND, {
                v: 1,
                ts: now,
                ttl_ms: ACTIVITY_TTL_MS,
                activities: [{ ...factorio, id: "x:1" }],
            }) as never,
        );
        expect(first.transport.getActivities(FRIEND)).toHaveLength(1);
        // A reload stops the transport before the delayed save; what it had is saved then.
        await first.transport.stop();

        now += 60_000;
        const second = setup({ storage: first.storage });
        second.transport.start();
        expect(second.transport.getActivities(FRIEND).map((a) => a.name)).toEqual(["Factorio"]);
        expect(second.onRemoteChange).toHaveBeenCalledWith(FRIEND);
        await second.transport.stop();

        now += ACTIVITY_TTL_MS;
        const third = setup({ storage: first.storage });
        third.transport.start();
        expect(third.transport.getActivities(FRIEND)).toEqual([]);
        await third.transport.stop();

        first.storage.setItem("aether_activity_cache:@me:example.org", "not json");
        const fourth = setup({ storage: first.storage });
        fourth.transport.start();
        expect(fourth.transport.getActivities(FRIEND)).toEqual([]);
        await fourth.transport.stop();
    });

    it("accepts activity from people in a shared Space, and drops updates held up past their lifetime", () => {
        const { client, transport, onRemoteChange } = setup();
        transport.start();
        const content = (ts: number) => ({
            v: 1,
            ts,
            ttl_ms: ACTIVITY_TTL_MS,
            activities: [{ id: "a", kind: 0, name: "Hades", origin: "detected" }],
        });
        // Sent an hour ago by a device that was offline: what it says is long over.
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(MEMBER, content(now - 60 * 60 * 1000)));
        expect(onRemoteChange).not.toHaveBeenCalled();
        client.emit(ClientEvent.ReceivedToDeviceMessage, received(MEMBER, content(now)));
        expect(transport.getActivities(MEMBER)).toHaveLength(1);
        void transport.stop();
    });

    it("holds back an update prepared before sharing was turned off", async () => {
        const crypto = makeFakeCrypto();
        let release!: () => void;
        const slow = new Promise<void>((resolve) => (release = resolve));
        const devices = crypto.getUserDeviceInfo.getMockImplementation()!;
        crypto.getUserDeviceInfo.mockImplementation(async (userIds) => {
            await slow;
            return devices(userIds);
        });
        const { client, transport } = setup({ crypto });
        transport.start();
        await flush();
        // The device query is still pending when sharing is switched off.
        privacy = { ...privacy, sharing: false };
        transport.update();
        release();
        await flush();
        expect(crypto.encryptToDeviceMessages).not.toHaveBeenCalled();
        expect(client.sendToDevice).not.toHaveBeenCalled();
        await transport.stop();
        expect(client.sendToDevice).not.toHaveBeenCalled();
    });

    it("encrypts only for devices their owner signed when insecure devices are excluded", async () => {
        const crypto = makeFakeCrypto({ [FRIEND]: ["PHONE", "ROGUE"] }, ["ROGUE"]);
        const { transport } = setup({ crypto, onlySignedDevices: true });
        transport.start();
        await flush();
        const [, devices] = crypto.encryptToDeviceMessages.mock.calls[0];
        expect(devices.filter((d) => d.userId === FRIEND).map((d) => d.deviceId)).toEqual(["PHONE"]);
        await transport.stop();
    });

    it("clears someone at once when they leave the Space", async () => {
        const specs: FakeRoomSpec[] = [
            { id: "!dm", members: [ME, FRIEND] },
            { id: "!space", members: [ME, FRIEND, MEMBER], space: true },
        ];
        const { client, crypto, transport } = setup({ roomSpecs: specs });
        transport.start();
        await flush();
        specs[1].members.splice(specs[1].members.indexOf(MEMBER), 1);
        specs[1].left = [MEMBER];
        client.emit(RoomMemberEvent.Membership, undefined, { roomId: "!space", userId: MEMBER });
        await flush();
        const last = crypto.encryptToDeviceMessages.mock.calls.at(-1)!;
        expect(last[1].map((d) => d.userId)).toEqual([MEMBER]);
        expect(last[2]).toMatchObject({ activities: [] });
        await transport.stop();
    });
});

describe("parseActivityContent", () => {
    it("drops unsafe links and Discord asset keys, and caps the lifetime", () => {
        const parsed = parseActivityContent({
            v: 1,
            ts: 1,
            ttl_ms: 10 ** 12,
            activities: [
                {
                    id: "a",
                    kind: 0,
                    name: "Game",
                    origin: "rich-presence",
                    assets: { largeImageUrl: "map_ascent", smallImageUrl: "mxc://example.org/abc_DEF-1" },
                    buttons: [
                        { label: "Bad", url: "javascript:alert(1)" },
                        { label: "Site", url: "https://example.org" },
                    ],
                    join: { kind: "url", url: "javascript:alert(1)" },
                },
                { id: "b", kind: 99, name: "Bad kind" },
            ],
        });
        expect(parsed?.ttl_ms).toBe(ACTIVITY_TTL_MS);
        expect(parsed?.activities).toEqual([
            {
                id: "a",
                kind: 0,
                name: "Game",
                origin: "rich-presence",
                assets: { smallImageUrl: "mxc://example.org/abc_DEF-1" },
                buttons: [{ label: "Site", url: "https://example.org" }],
            },
        ]);
        expect(parseActivityContent({ v: 2, ts: 1, ttl_ms: 1, activities: [] })).toBeUndefined();
    });

    it("accepts images only as mxc: media, and times only within the date range", () => {
        const parsed = parseActivityContent({
            v: 1,
            ts: 1,
            ttl_ms: 1000,
            activities: [
                {
                    id: "a",
                    kind: 0,
                    name: "Game",
                    origin: "rich-presence",
                    startedAt: 1e300,
                    assets: { largeImageUrl: "https://tracker.example/pixel.png" },
                    game: { iconUrl: "https://tracker.example/icon.png" },
                },
            ],
            recent: [{ id: "r", kind: 0, name: "Game", lastSeenAt: 2000, iconUrl: "https://tracker.example/r.png" }],
        });
        expect(parsed?.activities).toEqual([{ id: "a", kind: 0, name: "Game", origin: "rich-presence" }]);
        expect(parsed?.recent?.[0]).not.toHaveProperty("iconUrl");
        expect(parseActivityContent({ v: 1, ts: 1e300, ttl_ms: 1000, activities: [] })).toBeUndefined();
    });
});

/** Local storage in memory. */
function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
    const items = new Map<string, string>();
    return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
}
