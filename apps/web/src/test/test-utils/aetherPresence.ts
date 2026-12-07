/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { vi, type Mock } from "vitest";
import { type MatrixClient, TypedEventEmitter } from "matrix-js-sdk/src/matrix";

/** The client double, with an untyped `emit` so tests can fire any SDK event. */
export type FakeClient = MatrixClient & {
    emit(event: string, ...args: unknown[]): boolean;
    listenerCount(event: string): number;
};

export interface FakeRoomSpec {
    id: string;
    /** Joined member IDs, which may include the account itself. */
    members: string[];
    myMembership?: string;
    /** The room is a Space. */
    space?: boolean;
    /** People who were members but left (or were banned); the room still has a member record for them. */
    left?: string[];
}

/** A minimal client double for the Aether presence units. Test-only. */
export function makeFakeClient(
    opts: {
        userId?: string;
        rooms?: FakeRoomSpec[];
        direct?: Record<string, string[]>;
        ignored?: string[];
        crypto?: object | null;
    } = {},
): FakeClient {
    const userId = opts.userId ?? "@me:example.org";
    const specs = opts.rooms ?? [];
    const rooms = specs.map((spec) => ({
        roomId: spec.id,
        getMyMembership: () => spec.myMembership ?? "join",
        isSpaceRoom: () => spec.space === true,
        getLiveTimeline: () => ({ getEvents: () => [] }),
        getReadReceiptForUserId: () => null,
        getJoinedMemberCount: () => spec.members.length,
        getJoinedMembers: () => spec.members.map((m) => ({ userId: m, membership: "join" })),
        getMember: (id: string) =>
            spec.members.includes(id)
                ? { userId: id, membership: "join" }
                : spec.left?.includes(id)
                  ? { userId: id, membership: "leave" }
                  : null,
    }));
    const emitter = new TypedEventEmitter<string, Record<string, (...args: never[]) => void>>();
    return Object.assign(emitter, {
        getUserId: () => userId,
        getSafeUserId: () => userId,
        getRooms: () => rooms,
        getRoom: (id: string) => rooms.find((r) => r.roomId === id) ?? null,
        getAccountData: (type: string) =>
            type === "m.direct" && opts.direct ? { getContent: () => opts.direct } : undefined,
        getIgnoredUsers: () => opts.ignored ?? [],
        getCrypto: () => (opts.crypto === undefined ? null : opts.crypto),
        queueToDevice: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
        sendToDevice: vi
            .fn<(type: string, contentMap: Map<string, Map<string, unknown>>) => Promise<object>>()
            .mockResolvedValue({}),
        isGuest: () => false,
    }) as unknown as FakeClient;
}

type GetDevices = (userIds: string[]) => Promise<Map<string, Map<string, unknown>>>;
type Encrypt = (
    eventType: string,
    devices: { userId: string; deviceId: string }[],
    payload: unknown,
) => Promise<{ eventType: string; batch: unknown[] }>;

type VerificationStatus = (userId: string, deviceId: string) => Promise<{ signedByOwner: boolean } | null>;

export interface FakeCrypto {
    getUserDeviceInfo: Mock<GetDevices>;
    encryptToDeviceMessages: Mock<Encrypt>;
    getDeviceVerificationStatus: Mock<VerificationStatus>;
}

/**
 * A crypto double with one device per user that encrypts into one message per device. Devices named in `unsigned`
 * are not signed by their owner.
 */
export function makeFakeCrypto(devicesByUser: Record<string, string[]> = {}, unsigned: string[] = []): FakeCrypto {
    return {
        getDeviceVerificationStatus: vi.fn<VerificationStatus>(async (_userId, deviceId) => ({
            signedByOwner: !unsigned.includes(deviceId),
        })),
        getUserDeviceInfo: vi.fn<GetDevices>(
            async (userIds: string[]) =>
                new Map(
                    userIds.map((u) => [
                        u,
                        new Map((devicesByUser[u] ?? ["DEV"]).map((d) => [d, { deviceId: d, dehydrated: false }])),
                    ]),
                ),
        ),
        encryptToDeviceMessages: vi.fn<Encrypt>(
            async (eventType: string, devices: { userId: string; deviceId: string }[], payload: unknown) => ({
                eventType: "m.room.encrypted",
                batch: devices.map((d) => ({ ...d, payload: { wrapped: eventType, content: payload } })),
            }),
        ),
    };
}
