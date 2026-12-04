/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ClientEvent } from "matrix-js-sdk/src/matrix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeFakeClient, makeFakeCrypto } from "../../test/test-utils/aetherPresence";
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

function encryptedEvent(sender: string, content: unknown, encrypted = true) {
    return {
        getType: () => ACTIVITY_EVENT_TYPE,
        getSender: () => sender,
        isEncrypted: () => encrypted,
        getContent: () => content,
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

    function setup() {
        const crypto = makeFakeCrypto();
        const client = makeFakeClient({ direct: { [FRIEND]: ["!dm"] }, rooms, crypto });
        const onRemoteChange = vi.fn();
        const transport = new ActivityTransport({
            client,
            getPrivacy: () => privacy,
            getLocal: () => local,
            getRecent: () => recent,
            onRemoteChange,
            now: () => now,
        });
        return { client, crypto, transport, onRemoteChange };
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
        expect(client.queueToDevice).toHaveBeenCalledTimes(1);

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
        const { client, transport, onRemoteChange } = setup();
        transport.start();
        const content = {
            v: 1,
            ts: 1,
            ttl_ms: 60 * 60 * 1000,
            activities: [{ id: "a", kind: 0, name: "Hades", origin: "detected" }],
        };
        client.emit(ClientEvent.ToDeviceEvent, encryptedEvent(STRANGER, content));
        client.emit(ClientEvent.ToDeviceEvent, encryptedEvent(FRIEND, content, false));
        expect(onRemoteChange).not.toHaveBeenCalled();

        client.emit(ClientEvent.ToDeviceEvent, encryptedEvent(FRIEND, content));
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
});
