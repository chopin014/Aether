import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeysClaimRequest, KeysQueryRequest, UserId } from "@matrix-org/matrix-sdk-crypto-wasm";
import { type Room, type RoomMember } from "matrix-js-sdk/src/matrix";
// These tests cover Aether's patch to the SDK's Rust crypto, so they use the real implementation.
/* oxlint-disable no-restricted-imports */
import { KeyClaimManager } from "matrix-js-sdk/src/rust-crypto/KeyClaimManager";
import {
    AETHER_REMOTE_KEYS_TIMEOUT_MS,
    AETHER_SLOW_REMOTE_KEYS_TIMEOUT_MS,
    OutgoingRequestProcessor,
} from "matrix-js-sdk/src/rust-crypto/OutgoingRequestProcessor";
import {
    AETHER_KEYS_WAIT_MS,
    AETHER_SLOW_SERVER_RETRY_MS,
    RoomEncryptor,
} from "matrix-js-sdk/src/rust-crypto/RoomEncryptor";
/* oxlint-enable no-restricted-imports */

vi.mock("@matrix-org/matrix-sdk-crypto-wasm", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@matrix-org/matrix-sdk-crypto-wasm")>()),
    // The library itself is not started, so its identifiers are stood in for by plain ones.
    UserId: class {
        public constructor(private readonly id: string) {}
        public toString = (): string => this.id;
        public clone = (): unknown => this;
    },
    RoomId: class {},
    EncryptionSettings: class {},
    CollectStrategy: { deviceBasedStrategy: (): void => {}, identityBasedStrategy: (): void => {} },
}));

const FRIEND = "@friend:home.example";
const SLOW = "@slow:slow.example";

type Call = {
    path: string;
    body: Record<string, any>;
    signal: AbortSignal;
    answer: (response: object) => void;
};

/** A request as the encryption library makes it. */
function request<T extends typeof KeysClaimRequest | typeof KeysQueryRequest>(
    type: T,
    field: string,
    users: string[],
): InstanceType<T> {
    const body = JSON.stringify({ [field]: Object.fromEntries(users.map((user) => [user, {}])), timeout: 10_000 });
    return Object.create(type.prototype, { id: { value: "id" }, type: { value: 0 }, body: { value: body } });
}
const claim = (...users: string[]): KeysClaimRequest => request(KeysClaimRequest, "one_time_keys", users);
const query = (...users: string[]): KeysQueryRequest => request(KeysQueryRequest, "device_keys", users);

describe("asking slow servers for encryption keys", () => {
    let calls: Call[];
    let missing: Set<string>;
    let olmMachine: any;
    let processor: OutgoingRequestProcessor;
    let claims: KeyClaimManager;

    beforeEach(() => {
        vi.useFakeTimers();
        calls = [];
        missing = new Set();
        const http = {
            authedRequest: (_method: string, path: string, _query: object, body: string, opts: any) =>
                new Promise((resolve, reject) => {
                    const answer = (response: object): void => resolve(JSON.stringify(response));
                    calls.push({ path, body: JSON.parse(body), signal: opts.abortSignal, answer });
                    opts.abortSignal?.addEventListener("abort", () => reject(new DOMException("", "AbortError")));
                }),
        };
        olmMachine = {
            markRequestAsSent: vi.fn().mockResolvedValue(true),
            updateTrackedUsers: vi.fn().mockResolvedValue(undefined),
            getMissingSessions: vi.fn(async (users: UserId[]) => {
                const wanted = users.map(String).filter((user) => missing.has(user));
                return wanted.length ? claim(...wanted) : undefined;
            }),
            shareRoomKey: vi.fn().mockResolvedValue([]),
        };
        const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), trace: vi.fn() };
        processor = new OutgoingRequestProcessor(logger as any, olmMachine, http as any);
        claims = new KeyClaimManager(olmMachine, processor);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

    /** Have the server fail to answer for a slow server's user, so that it is known to be slow. */
    async function learnSlow(kind: typeof claim | typeof query): Promise<void> {
        const asked = processor.makeOutgoingRequest(kind(SLOW) as any);
        await settle();
        calls.at(-1)!.answer({ failures: { "slow.example": {} } });
        await asked;
        calls.length = 0;
    }

    function encryptor(...users: string[]): RoomEncryptor {
        const members = users.map((userId) => ({ userId, membership: "join" }) as RoomMember);
        const room = {
            roomId: "!room:home.example",
            getJoinedMembers: () => members,
            getEncryptionTargetMembers: async () => members,
            shouldEncryptForInvitedMembers: () => false,
            getHistoryVisibility: () => "shared",
            getBlacklistUnverifiedDevices: () => null,
        } as unknown as Room;
        const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), trace: vi.fn() };
        const requests = {
            outgoingRequestProcessor: processor,
            doProcessOutgoingRequests: async (): Promise<void> => {},
        };
        return new RoomEncryptor(logger as any, olmMachine, claims, requests as any, room, {
            algorithm: "m.megolm.v1.aes-sha2",
        });
    }
    /** Prepares a message, and tells whether it has stopped waiting. */
    function prepare(room: RoomEncryptor): { done: boolean; promise: Promise<void> } {
        const state = { done: false, promise: Promise.resolve() };
        state.promise = room.prepareForEncryption(false, { kind: 0, errorOnVerifiedUserProblems: false } as any);
        state.promise.then(
            () => (state.done = true),
            () => {},
        );
        return state;
    }

    it("gives other servers little time at first, and the usual time once they were too slow", async () => {
        for (const kind of [claim, query]) {
            void processor.makeOutgoingRequest(kind(FRIEND, SLOW) as any);
            await settle();
            expect(calls[0].body.timeout).toBe(AETHER_REMOTE_KEYS_TIMEOUT_MS);
            calls[0].answer({ failures: { "slow.example": {} } });
            await settle();
            calls.length = 0;

            void processor.makeOutgoingRequest(kind(SLOW) as any);
            void processor.makeOutgoingRequest(kind(FRIEND, SLOW) as any);
            await settle();
            expect(calls.map((call) => call.body.timeout)).toEqual([
                AETHER_SLOW_REMOTE_KEYS_TIMEOUT_MS,
                AETHER_REMOTE_KEYS_TIMEOUT_MS,
            ]);
            // It answers in the end, so it is not slow any more.
            calls[1].answer({});
            calls[0].answer({});
            await settle();
            calls.length = 0;
            void processor.makeOutgoingRequest(kind(SLOW) as any);
            await settle();
            expect(calls[0].body.timeout).toBe(AETHER_REMOTE_KEYS_TIMEOUT_MS);
            calls[0].answer({});
            await settle();
            calls.length = 0;
        }
    });

    it("does not hold a message for a server that was too slow before", async () => {
        await learnSlow(claim);
        missing.add(SLOW);
        const message = prepare(encryptor(FRIEND, SLOW));
        await settle(300);
        expect(calls).toHaveLength(1);
        expect(message.done).toBe(true);

        // Nor the next one, though the slow server has still not answered.
        const next = prepare(encryptor(FRIEND, SLOW));
        await settle(300);
        expect(next.done).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0].signal.aborted).toBe(false);
    });

    it("waits for keys that can be had soon", async () => {
        missing.add(FRIEND);
        const message = prepare(encryptor(FRIEND));
        await settle(1000);
        expect(message.done).toBe(false);
        expect(olmMachine.shareRoomKey).not.toHaveBeenCalled();
        calls[0].answer({});
        await settle();
        expect(message.done).toBe(true);
    });

    it("stops waiting for a homeserver that does not answer", async () => {
        missing.add(FRIEND);
        const message = prepare(encryptor(FRIEND));
        await settle(AETHER_KEYS_WAIT_MS - 50);
        expect(message.done).toBe(false);
        await settle(200);
        expect(message.done).toBe(true);
    });

    it("asks for everyone else's keys first, and for a slow server's by themselves", async () => {
        await learnSlow(claim);
        missing.add(SLOW);
        const first = prepare(encryptor(SLOW));
        await settle(50);
        expect(first.done).toBe(true);

        missing.add(FRIEND);
        const message = prepare(encryptor(FRIEND, SLOW));
        await settle(50);
        expect(calls[0].signal.aborted).toBe(true);
        expect(Object.keys(calls[1].body.one_time_keys)).toEqual([FRIEND]);
        await settle(1000);
        expect(message.done).toBe(false);
        missing.delete(FRIEND);
        calls[1].answer({});
        await settle(50);
        expect(message.done).toBe(true);
        expect(Object.keys(calls[2].body.one_time_keys)).toEqual([SLOW]);
    });

    it("does not leave keys waiting behind a slow server's that were still being prepared", async () => {
        await learnSlow(claim);
        missing.add(SLOW);
        missing.add(FRIEND);
        const prepared = olmMachine.getMissingSessions.getMockImplementation();
        olmMachine.getMissingSessions.mockImplementationOnce(async (users: UserId[]) => {
            await new Promise((resolve) => setTimeout(resolve, 50));
            return prepared(users);
        });
        const slow = claims.ensureSessionsForUsers({ info: vi.fn() } as any, [new UserId(SLOW)]);
        await settle(10);
        const message = prepare(encryptor(FRIEND, SLOW));
        await settle(100);
        await expect(slow).resolves.toBeUndefined();
        expect(calls.map((call) => Object.keys(call.body.one_time_keys))).toEqual([[SLOW], [FRIEND]]);
        expect(calls[0].signal.aborted).toBe(true);
        expect(message.done).toBe(false);
        missing.delete(FRIEND);
        calls[1].answer({});
        await settle();
        expect(message.done).toBe(true);
    });

    it("waits for everyone else's keys while a slow server is asked for devices", async () => {
        await learnSlow(query);
        const room = encryptor(FRIEND, SLOW);
        const first = prepare(room);
        await settle();
        expect(first.done).toBe(true);
        olmMachine.shareRoomKey.mockClear();

        void processor.makeOutgoingRequest(query(SLOW) as any);
        await settle();
        missing.add(FRIEND);
        missing.add(SLOW);
        const message = prepare(room);
        await settle(600);
        expect(olmMachine.shareRoomKey).not.toHaveBeenCalled();
        expect(message.done).toBe(false);
        expect(calls).toHaveLength(2);
        expect(Object.keys(calls[1].body.one_time_keys)).toEqual([FRIEND]);
        calls[1].answer({});
        await settle(50);
        expect(message.done).toBe(true);
        expect(calls[0].signal.aborted).toBe(false);
    });

    it("gives up asking a slow server when someone's devices changed meanwhile", async () => {
        await learnSlow(query);
        const asked = processor.makeOutgoingRequest(query(SLOW) as any).catch((e: Error) => e);
        await settle();
        const room = encryptor(SLOW);
        room.aetherFetchKeys();
        await settle();
        // The first message of a room may need users never asked for.
        expect(calls[0].signal.aborted).toBe(true);
        await expect(asked).resolves.toBeInstanceOf(Error);

        const again = processor.makeOutgoingRequest(query(SLOW) as any).catch((e: Error) => e);
        await settle();
        room.aetherFetchKeys();
        await settle();
        expect(calls[1].signal.aborted).toBe(false);
        processor.aetherDevicesChanged();
        room.aetherFetchKeys();
        await settle();
        expect(calls[1].signal.aborted).toBe(true);
        await again;
    });

    it("asks a slow server again later, for the next message", async () => {
        missing.add(SLOW);
        const message = prepare(encryptor(SLOW));
        await settle();
        // The encryption library leaves out servers that failed for a while.
        missing.delete(SLOW);
        calls[0].answer({ failures: { "slow.example": {} } });
        await settle();
        missing.add(SLOW);
        expect(message.done).toBe(true);
        expect(calls).toHaveLength(1);
        await settle(AETHER_SLOW_SERVER_RETRY_MS);
        expect(calls).toHaveLength(2);
        expect(calls[1].body.timeout).toBe(AETHER_SLOW_REMOTE_KEYS_TIMEOUT_MS);
    });

    it("fetches keys ahead of a message without sharing the room's key", async () => {
        missing.add(FRIEND);
        encryptor(FRIEND).aetherFetchKeys();
        await settle();
        expect(calls).toHaveLength(1);
        calls[0].answer({});
        await settle();
        expect(olmMachine.shareRoomKey).not.toHaveBeenCalled();
    });
});
