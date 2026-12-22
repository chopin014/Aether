// @vitest-environment happy-dom

import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";

import { OWNER_LOCK_NAME, RESUME_CONN_ID, type ResumeEligibility, ResumeSession } from "./ResumeSession";
import { RESUME_SHAPE_VERSION, type ResumeContext } from "./ResumeCheckpoint";
import { SlidingSyncCache } from "./SlidingSyncCache";

const userId = "@alice:example.org";
const deviceId = "DEVICE";
const nonceKey = `aether_sliding_sync_resume_nonce:${userId}|${deviceId}`;

/** Web Locks for one origin, shared by the windows of a test: each exclusive lock is granted to one holder at once. */
class FakeLocks {
    private readonly queues = new Map<string, Array<() => void>>();
    private readonly held = new Set<string>();

    public request = (
        name: string,
        options: { mode?: string; signal?: AbortSignal },
        callback: () => Promise<void>,
    ): Promise<void> =>
        new Promise((resolve, reject) => {
            const grant = (): void => {
                options.signal?.removeEventListener("abort", onAbort);
                this.held.add(name);
                void callback()
                    .then(resolve, reject)
                    .finally(() => {
                        this.held.delete(name);
                        this.queues.get(name)?.shift()?.();
                    });
            };
            const onAbort = (): void => {
                const queue = this.queues.get(name) ?? [];
                const index = queue.indexOf(grant);
                if (index >= 0) queue.splice(index, 1);
                reject(new DOMException("aborted", "AbortError"));
            };
            options.signal?.addEventListener("abort", onAbort);
            if (this.held.has(name)) {
                const queue = this.queues.get(name) ?? [];
                queue.push(grant);
                this.queues.set(name, queue);
            } else {
                grant();
            }
        });

    public isHeld(name: string): boolean {
        return this.held.has(name);
    }
}

const eligible = (overrides: Partial<ResumeEligibility> = {}): ResumeEligibility => ({
    enabled: true,
    userId,
    deviceId,
    isGuest: false,
    serverOffersSlidingSync: true,
    unusable: false,
    persistentCrypto: true,
    lowBandwidth: false,
    cacheStorage: true,
    ...overrides,
});

/** Replace a storage method for one test: happy-dom's storage is not restored with the other mocks. */
const stubStorage = (method: "setItem" | "removeItem", implementation: () => void): void => {
    const spy = vi.spyOn(localStorage, method).mockImplementation(implementation);
    onTestFinished(() => spy.mockRestore());
};

const crypto = (keys: Record<string, string> | Error): CryptoApi =>
    ({
        getOwnDeviceKeys: async () => {
            if (keys instanceof Error) throw keys;
            return keys;
        },
    }) as unknown as CryptoApi;

describe("ResumeSession", () => {
    let locks: FakeLocks;
    let session: ResumeSession;

    beforeEach(() => {
        locks = new FakeLocks();
        vi.stubGlobal("navigator", { ...navigator, locks });
        localStorage.clear();
        sessionStorage.clear();
        session = ResumeSession.resetForTests();
    });

    afterEach(async () => {
        await session.release();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        localStorage.clear();
        sessionStorage.clear();
    });

    describe("ownership", () => {
        it("holds the origin's owner lock once granted, and retires the generation before", async () => {
            const before = session.generation;
            await expect(session.acquire(() => true)).resolves.toBe(true);
            expect(session.isOwner).toBe(true);
            expect(locks.isHeld(OWNER_LOCK_NAME)).toBe(true);
            expect(session.isCurrent(before)).toBe(false);
        });

        it("lets a window taking over own it only once the window before has released it", async () => {
            await session.acquire(() => true);
            const next = new ResumeSession();
            let granted: boolean | undefined;
            void next.acquire(() => true).then((result) => (granted = result));
            await Promise.resolve();
            await Promise.resolve();
            expect(granted).toBeUndefined();
            expect(next.isOwner).toBe(false);

            await session.release();
            await vi.waitFor(() => expect(granted).toBe(true));
            expect(session.isOwner).toBe(false);
            expect(next.isOwner).toBe(true);
            await next.release();
        });

        it("keeps the lock until the work it owns has settled", async () => {
            await session.acquire(() => true);
            const write = Promise.withResolvers<void>();
            session.trackOwnedWork(write.promise);
            const generation = session.generation;
            const releasing = session.release();
            // In the calling task: nothing from this generation goes on.
            expect(session.isCurrent(generation)).toBe(false);
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(locks.isHeld(OWNER_LOCK_NAME)).toBe(true);
            write.reject(new Error("failed write"));
            await releasing;
            await vi.waitFor(() => expect(locks.isHeld(OWNER_LOCK_NAME)).toBe(false));
        });

        it("keeps the lock for work tracked while it waits for earlier work", async () => {
            await session.acquire(() => true);
            const write = Promise.withResolvers<void>();
            session.trackOwnedWork(write.promise);
            const releasing = session.release();
            // Such as closing the stores once the client has stopped.
            const closing = Promise.withResolvers<void>();
            session.trackOwnedWork(closing.promise);
            write.resolve();
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(locks.isHeld(OWNER_LOCK_NAME)).toBe(true);
            closing.resolve();
            await releasing;
            await vi.waitFor(() => expect(locks.isHeld(OWNER_LOCK_NAME)).toBe(false));
        });

        it("gives the lock straight back when this window lost the session lock while waiting", async () => {
            await session.acquire(() => true);
            const next = new ResumeSession();
            const granted = next.acquire(() => false);
            await session.release();
            await expect(granted).resolves.toBe(false);
            expect(next.isOwner).toBe(false);
            await vi.waitFor(() => expect(locks.isHeld(OWNER_LOCK_NAME)).toBe(false));
        });

        it("stops waiting when released before the lock is granted", async () => {
            await session.acquire(() => true);
            const next = new ResumeSession();
            const granted = next.acquire(() => true);
            await next.release();
            await expect(granted).resolves.toBe(false);
            await session.release();
            await vi.waitFor(() => expect(locks.isHeld(OWNER_LOCK_NAME)).toBe(false));
            expect(next.isOwner).toBe(false);
        });

        it("never owns anything without Web Locks", async () => {
            vi.stubGlobal("navigator", { ...navigator, locks: undefined });
            expect(ResumeSession.hasLocks).toBe(false);
            await expect(session.acquire(() => true)).resolves.toBe(false);
            expect(session.isOwner).toBe(false);
            expect(session.isEligible(eligible())).toBe(false);
        });

        it("tells whether any stored login has resume state", () => {
            expect(session.hasPriorState()).toBe(false);
            localStorage.setItem(nonceKey, "nonce");
            expect(session.hasPriorState()).toBe(true);
        });
    });

    describe("nonce", () => {
        it("is created only by the owner, and kept across starts", async () => {
            expect(session.ensureNonce(userId, deviceId)).toBeUndefined();
            expect(localStorage.getItem(nonceKey)).toBeNull();
            await session.acquire(() => true);
            const nonce = session.ensureNonce(userId, deviceId);
            expect(nonce).toMatch(/^[0-9a-f-]{36}$/);
            expect(localStorage.getItem(nonceKey)).toBe(nonce);
            expect(session.ensureNonce(userId, deviceId)).toBe(nonce);
        });

        it("is not used when it does not read back", async () => {
            await session.acquire(() => true);
            stubStorage("setItem", () => {});
            expect(session.ensureNonce(userId, deviceId)).toBeUndefined();
        });

        it("is not used when storage refuses it", async () => {
            await session.acquire(() => true);
            stubStorage("setItem", () => {
                throw new DOMException("full", "QuotaExceededError");
            });
            expect(session.ensureNonce(userId, deviceId)).toBeUndefined();
        });
    });

    describe("invalidate", () => {
        it("removes the nonce and clears the live cache's position, retiring the generation at once", async () => {
            localStorage.setItem(nonceKey, "nonce");
            const cache = new SlidingSyncCache(userId, deviceId);
            const cleared = Promise.withResolvers<void>();
            const clearResume = vi.spyOn(cache, "clearResume").mockReturnValue(cleared.promise);
            const deleteSession = vi.spyOn(SlidingSyncCache, "deleteSession");
            const generation = session.generation;
            const fencing = session.invalidate(userId, deviceId, cache);
            expect(session.isCurrent(generation)).toBe(false);
            expect(localStorage.getItem(nonceKey)).toBeNull();
            expect(clearResume).toHaveBeenCalled();
            expect(deleteSession).not.toHaveBeenCalled();
            cleared.resolve();
            await fencing;
            await cache.dispose();
        });

        it("deletes the session's database without a live cache, or with another session's", async () => {
            const deleteSession = vi.spyOn(SlidingSyncCache, "deleteSession").mockResolvedValue(undefined);
            await session.invalidate(userId, deviceId);
            expect(deleteSession).toHaveBeenCalledWith(userId, deviceId);

            const other = new SlidingSyncCache("@bob:example.org", deviceId);
            const clearResume = vi.spyOn(other, "clearResume");
            await session.invalidate(userId, deviceId, other);
            const otherDevice = new SlidingSyncCache(userId, "OTHER");
            const clearOtherDevice = vi.spyOn(otherDevice, "clearResume");
            await session.invalidate(userId, deviceId, otherDevice);
            expect(clearResume).not.toHaveBeenCalled();
            expect(clearOtherDevice).not.toHaveBeenCalled();
            expect(deleteSession).toHaveBeenCalledTimes(3);
            await other.dispose();
            await otherDevice.dispose();
        });

        it("marks the rows orphaned when they cannot be deleted, and clears the mark once they are", async () => {
            localStorage.setItem(nonceKey, "nonce");
            const deleteSession = vi
                .spyOn(SlidingSyncCache, "deleteSession")
                .mockRejectedValueOnce(new Error("Deleting is blocked"));
            // The nonce fence stands, so this does not fail.
            await session.invalidate(userId, deviceId);
            expect(session.isOrphaned(userId, deviceId)).toBe(true);

            deleteSession.mockResolvedValue(undefined);
            await session.invalidate(userId, deviceId);
            expect(session.isOrphaned(userId, deviceId)).toBe(false);
        });

        it("fails when neither the nonce nor the saved position could be removed", async () => {
            localStorage.setItem(nonceKey, "nonce");
            stubStorage("removeItem", () => {});
            vi.spyOn(SlidingSyncCache, "deleteSession").mockRejectedValue(new Error("Deleting is blocked"));
            await expect(session.invalidate(userId, deviceId)).rejects.toThrow(
                "Could not fence the sliding sync resume state",
            );
        });
    });

    it("asks only the next start to sync afresh", () => {
        expect(session.consumeFreshStartBypass(userId, deviceId)).toBe(false);
        expect(session.setFreshStartBypass(userId, deviceId)).toBe(true);
        expect(session.consumeFreshStartBypass("@bob:example.org", deviceId)).toBe(false);
        expect(session.consumeFreshStartBypass(userId, deviceId)).toBe(true);
        expect(session.consumeFreshStartBypass(userId, deviceId)).toBe(false);
    });

    it("allows one automatic recovery per browser session and login", () => {
        expect(session.takeRecoveryRetry(userId, deviceId)).toBe(true);
        expect(session.takeRecoveryRetry(userId, deviceId)).toBe(false);
        expect(session.takeRecoveryRetry("@bob:example.org", deviceId)).toBe(true);
    });

    it("answers a refused position with a new one once per browser session and login, apart from other recoveries", () => {
        expect(session.takeRebuild(userId, deviceId)).toBe(true);
        expect(session.takeRebuild(userId, deviceId)).toBe(false);
        expect(session.takeRebuild("@bob:example.org", deviceId)).toBe(true);
        expect(session.takeRecoveryRetry(userId, deviceId)).toBe(true);
    });

    it("allows no automatic recovery when spending it cannot be recorded, so it never loops", () => {
        const spy = vi.spyOn(sessionStorage, "setItem").mockImplementation(() => {});
        onTestFinished(() => spy.mockRestore());
        expect(session.takeRecoveryRetry(userId, deviceId)).toBe(false);
        expect(session.takeRecoveryRetry(userId, deviceId)).toBe(false);
    });

    describe("fingerprint", () => {
        it("hashes the ed25519 key, then the curve25519 key", async () => {
            const keys = { ed25519: "ED", curve25519: "CURVE" };
            const expected = new Uint8Array(
                await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode('["ED","CURVE"]')),
            );
            const hex = Array.from(expected, (byte) => byte.toString(16).padStart(2, "0")).join("");
            await expect(ResumeSession.fingerprint(crypto(keys))).resolves.toBe(hex);
            await expect(ResumeSession.fingerprint(crypto({ ed25519: "CURVE", curve25519: "ED" }))).resolves.not.toBe(
                hex,
            );
        });

        it.each([
            ["a key is missing", crypto({ ed25519: "ED" })],
            ["the keys cannot be read", crypto(new Error("closed"))],
            ["crypto did not start", undefined],
        ])("is unknown when %s", async (_, api) => {
            await expect(ResumeSession.fingerprint(api)).resolves.toBeUndefined();
        });
    });

    it("describes the request shape the same way whatever the order of the profile fields", () => {
        const shape = ResumeSession.shape({ retention: false }, ["b", "a", "b"]);
        expect(JSON.parse(shape)).toEqual({
            version: RESUME_SHAPE_VERSION,
            retention: false,
            profileFields: ["a", "b"],
        });
        expect(ResumeSession.shape({ retention: false }, ["a", "b"])).toBe(shape);
        expect(ResumeSession.shape({ retention: true }, ["a", "b"])).not.toBe(shape);
        expect(ResumeSession.shape({ retention: false }, undefined)).not.toBe(shape);
    });

    describe("eligibility", () => {
        it("allows a resume only when everything is known to allow it", async () => {
            expect(session.isEligible(eligible())).toBe(false);
            await session.acquire(() => true);
            expect(session.isEligible(eligible())).toBe(true);
        });

        it.each<[string, Partial<ResumeEligibility>]>([
            ["the flag is off", { enabled: false }],
            ["the user is unknown", { userId: null }],
            ["the device is unknown", { deviceId: undefined }],
            ["the user is a guest", { isGuest: true }],
            ["the server's answer is unknown", { serverOffersSlidingSync: undefined }],
            ["the server offers no sliding sync", { serverOffersSlidingSync: false }],
            ["sliding sync failed here lately", { unusable: true }],
            ["crypto does not persist", { persistentCrypto: false }],
            ["the app saves bandwidth", { lowBandwidth: true }],
            ["the cache cannot be stored", { cacheStorage: false }],
        ])("rules a resume out when %s", async (_, overrides) => {
            await session.acquire(() => true);
            expect(session.isEligible(eligible(overrides))).toBe(false);
        });
    });

    describe("plan", () => {
        const context = { conn_id: RESUME_CONN_ID } as ResumeContext;

        it("resumes when eligible and the context can be built", async () => {
            await session.acquire(() => true);
            const invalidate = vi.spyOn(session, "invalidate");
            await expect(session.plan(eligible(), true, async () => context)).resolves.toEqual({
                kind: "resume",
                context,
            });
            expect(invalidate).not.toHaveBeenCalled();
        });

        it.each([
            ["the start is not eligible", eligible({ enabled: false }), async () => context],
            ["the context cannot be built", eligible(), async () => undefined],
        ])("fences the saved state and syncs ordinarily when %s", async (_, input, resolve) => {
            await session.acquire(() => true);
            localStorage.setItem(nonceKey, "nonce");
            const cache = new SlidingSyncCache(userId, deviceId);
            const invalidate = vi.spyOn(session, "invalidate").mockResolvedValue(undefined);
            await expect(session.plan(input, true, resolve, cache)).resolves.toEqual({ kind: "ordinary" });
            expect(invalidate).toHaveBeenCalledWith(userId, deviceId, cache);
            await cache.dispose();
        });

        it("fences the saved state before regular sync", async () => {
            localStorage.setItem(nonceKey, "nonce");
            const invalidate = vi.spyOn(session, "invalidate").mockResolvedValue(undefined);
            await expect(session.plan(eligible({ enabled: false }), false, async () => context)).resolves.toEqual({
                kind: "regular",
            });
            expect(invalidate).toHaveBeenCalledWith(userId, deviceId, undefined);
        });

        it("syncs afresh once after a recovery asked it to", async () => {
            await session.acquire(() => true);
            session.setFreshStartBypass(userId, deviceId);
            const invalidate = vi.spyOn(session, "invalidate").mockResolvedValue(undefined);
            await expect(session.plan(eligible(), true, async () => context)).resolves.toEqual({ kind: "ordinary" });
            expect(invalidate).toHaveBeenCalled();
            await expect(session.plan(eligible(), true, async () => context)).resolves.toEqual({
                kind: "resume",
                context,
            });
        });

        it("does not resume when the session was fenced while the context was built", async () => {
            await session.acquire(() => true);
            const invalidate = vi.spyOn(session, "invalidate");
            const plan = await session.plan(eligible(), true, async () => {
                // Such as a logout in the meantime.
                await session.invalidate(userId, deviceId);
                return context;
            });
            expect(plan).toEqual({ kind: "ordinary" });
            expect(invalidate).toHaveBeenCalledTimes(1);
        });

        it("keeps the rooms an ordinary login saved when a start cannot resume", async () => {
            await session.acquire(() => true);
            const invalidate = vi.spyOn(session, "invalidate").mockResolvedValue(undefined);
            const input = eligible({ lowBandwidth: true });
            await expect(session.plan(input, true, async () => context)).resolves.toEqual({ kind: "ordinary" });
            expect(invalidate).not.toHaveBeenCalled();

            // Rows a fence could not delete are not such rooms: deleting them is tried again.
            vi.spyOn(session, "isOrphaned").mockReturnValue(true);
            await expect(session.plan(input, true, async () => context)).resolves.toEqual({ kind: "ordinary" });
            expect(invalidate).toHaveBeenCalledTimes(1);
        });

        it("touches nothing for a login that never resumed, in a window that does not own resume", async () => {
            const invalidate = vi.spyOn(session, "invalidate");
            await expect(session.plan(eligible(), true, async () => context)).resolves.toEqual({ kind: "ordinary" });
            expect(invalidate).not.toHaveBeenCalled();
        });

        it("fails the start when the saved state can be fenced in no way", async () => {
            localStorage.setItem(nonceKey, "nonce");
            vi.spyOn(session, "invalidate").mockRejectedValue(new Error("Could not fence"));
            await expect(session.plan(eligible({ enabled: false }), true, async () => context)).rejects.toThrow(
                "Could not fence",
            );
        });
    });

    describe("context", () => {
        const keys = crypto({ ed25519: "ED", curve25519: "CURVE" });

        it("is frozen, with the nonce, the device keys and the resumable connection", async () => {
            await session.acquire(() => true);
            const context = await session.context("https://example.org", userId, deviceId, keys, "shape");
            expect(context).toEqual({
                baseUrl: "https://example.org",
                sessionNonce: localStorage.getItem(nonceKey),
                deviceKeyFingerprint: await ResumeSession.fingerprint(keys),
                shape: "shape",
                conn_id: RESUME_CONN_ID,
            });
            expect(Object.isFrozen(context)).toBe(true);
        });

        it("is not built for a window that does not own resume", async () => {
            await expect(
                session.context("https://example.org", userId, deviceId, keys, "shape"),
            ).resolves.toBeUndefined();
        });

        it("is not built without the device keys", async () => {
            await session.acquire(() => true);
            await expect(
                session.context("https://example.org", userId, deviceId, crypto(new Error("closed")), "shape"),
            ).resolves.toBeUndefined();
        });
    });
});
