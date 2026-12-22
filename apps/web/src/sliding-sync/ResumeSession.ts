import { logger } from "matrix-js-sdk/src/logger";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";

import { RESUME_SHAPE_VERSION, type ResumeCheckpoint, type ResumeContext } from "./ResumeCheckpoint";
import { SlidingSyncCache } from "./SlidingSyncCache";

/** The connection a resumable sliding sync loop uses. Change it with {@link RESUME_SHAPE_VERSION}. */
export const RESUME_CONN_ID = "aether-resume-v1";
/** The Web Lock held by the one window that may resume, write the checkpoint or poll the resumable connection. */
export const OWNER_LOCK_NAME = "aether-sliding-sync-owner";

/** Each stored login's resume nonce: a new one means a new generation, which no saved position belongs to. */
const NONCE_PREFIX = "aether_sliding_sync_resume_nonce:";
/** Set before a recovery reload so the next start syncs afresh once, without resuming. */
const BYPASS_PREFIX = "aether_sliding_sync_fresh_start:";
/** Set once a browser session has spent its one automatic recovery from a failed resumed connection. */
const RETRY_PREFIX = "aether_sliding_sync_recovered:";
/** Set once a browser session has answered a refused saved position with a new resumable connection. */
const REBUILD_PREFIX = "aether_sliding_sync_rebuilt:";
/** Set when a fenced session's saved data could not be deleted, so even the ordinary loader skips it. */
const ORPHAN_PREFIX = "aether_sliding_sync_orphaned:";

const loginKey = (userId: string, deviceId: string): string => `${userId}|${deviceId}`;

/** What decides whether a start may resume. Every field must be known: anything uncertain means no resume. */
export interface ResumeEligibility {
    /** `feature_sliding_sync_resume`. */
    enabled: boolean;
    userId?: string | null;
    deviceId?: string | null;
    isGuest: boolean;
    /** The server's answer, including one kept from before: only true allows a resume. */
    serverOffersSlidingSync: boolean | undefined;
    /** Sliding sync failed on this server lately. */
    unusable: boolean;
    /** Rust crypto started on this client with its IndexedDB store, `useIndexedDB: true`. */
    persistentCrypto: boolean;
    lowBandwidth: boolean;
    /** The cache's IndexedDB works. */
    cacheStorage: boolean;
}

/** What a start does with sliding sync, decided once before the manager is set up. */
export type ResumePlan =
    /** Resume from a validated checkpoint, or start a checkpointed connection without one. */
    | { kind: "resume"; context: ResumeContext; checkpoint?: ResumeCheckpoint }
    /** Today's sliding sync, without checkpoints: any stale resume state is fenced first. */
    | { kind: "ordinary" }
    /** Regular sync: any stale resume state is fenced first. */
    | { kind: "regular" };

/**
 * Owns resumable sliding sync for this origin: which window may use it, the stored login's nonce, the frozen
 * context a checkpoint must match, and fencing a session's resume state whenever it can no longer be trusted.
 *
 * A window waiting for ownership opens no crypto, touches no cache and polls nothing. Without Web Locks, nothing is
 * ever resumed: the session lock alone keeps regular and ordinary sliding sync safe.
 */
export class ResumeSession {
    private static internalInstance = new ResumeSession();

    public static get instance(): ResumeSession {
        return ResumeSession.internalInstance;
    }

    /** For tests: a fresh instance in place of the shared one. */
    public static resetForTests(): ResumeSession {
        ResumeSession.internalInstance = new ResumeSession();
        return ResumeSession.internalInstance;
    }

    // The held lock's release, while this window owns resume.
    private releaseLock?: () => void;
    private acquiring?: { cancel: () => void; result: Promise<boolean> };
    // Bumped whenever ownership or the session's resume state is fenced: continuations from before stop.
    private generationNumber = 0;
    // Work started inside the lock that must finish before it is released, such as the loop and the cache writer.
    private readonly ownedWork = new Set<Promise<unknown>>();
    // Set once this window gives ownership up, such as on a takeover.
    private released = false;

    /** The current generation. Work holding an older one must stop. */
    public get generation(): number {
        return this.generationNumber;
    }

    /** Whether a generation is still the current one. */
    public isCurrent(generation: number): boolean {
        return generation === this.generationNumber;
    }

    /** Retire the current generation, such as when the stored logins are wiped: nothing started before goes on. */
    public retire(): void {
        this.generationNumber++;
    }

    /**
     * Whether this window gave resume up, such as when another window took its session over. Startup work begun
     * before, such as opening crypto, must not go on.
     */
    public get isReleased(): boolean {
        return this.released;
    }

    /** Whether this window holds the owner lock. */
    public get isOwner(): boolean {
        return this.releaseLock !== undefined;
    }

    /** Whether Web Locks are available. Without them nothing resumes. */
    public static get hasLocks(): boolean {
        return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
    }

    /**
     * Whether any stored login has resume state. A window taking over must then own it, even with the flag off, so
     * it can fence that state before anything else touches it.
     */
    public hasPriorState(): boolean {
        try {
            for (let i = 0; i < localStorage.length; i++) {
                if (localStorage.key(i)?.startsWith(NONCE_PREFIX)) return true;
            }
        } catch {
            // Unreadable storage holds nothing usable.
        }
        return false;
    }

    /**
     * Wait for the exclusive owner lock. The lock is held until {@link release}, a takeover or a crash.
     * @param stillClaimant - Whether this window still holds the session lock: checked once the lock is granted.
     * @returns True once held. False without Web Locks, when cancelled, or when this window lost the session lock
     *     while waiting.
     */
    public acquire(stillClaimant: () => boolean): Promise<boolean> {
        if (this.releaseLock) return Promise.resolve(true);
        if (this.acquiring) return this.acquiring.result;
        if (!ResumeSession.hasLocks) return Promise.resolve(false);
        const abort = new AbortController();
        const granted = Promise.withResolvers<boolean>();
        const request = navigator.locks
            .request(OWNER_LOCK_NAME, { mode: "exclusive", signal: abort.signal }, async () => {
                // Storage may have changed while waiting, such as a logout in the window that held the lock.
                if (abort.signal.aborted || !stillClaimant()) {
                    granted.resolve(false);
                    return;
                }
                const held = Promise.withResolvers<void>();
                this.releaseLock = held.resolve;
                this.released = false;
                this.generationNumber++;
                granted.resolve(true);
                // Pending until released: the lock is held for as long as this window owns resume.
                await held.promise;
            })
            .catch((error: unknown) => {
                if (!abort.signal.aborted) logger.warn("ResumeSession: could not take the owner lock", error);
                granted.resolve(false);
            });
        void request;
        const result = granted.promise.finally(() => {
            if (this.acquiring?.result === result) this.acquiring = undefined;
        });
        this.acquiring = { cancel: () => abort.abort(), result };
        return result;
    }

    /**
     * Keep the lock until this work settles, such as the sync loop or a cache write, so a window taking over never
     * overlaps it.
     */
    public trackOwnedWork(work: Promise<unknown>): void {
        const settled = work.catch(() => undefined);
        this.ownedWork.add(settled);
        void settled.finally(() => this.ownedWork.delete(settled));
    }

    /** Resolves once the work tracked so far has settled, such as a start that is opening crypto. */
    public ownedWorkSettled(): Promise<void> {
        return Promise.all(this.ownedWork).then(() => undefined);
    }

    /**
     * Give up ownership: in the calling task, retire the generation and stop waiting for the lock; release it once
     * the owned work has settled, including work tracked while waiting.
     */
    public async release(): Promise<void> {
        this.generationNumber++;
        this.released = true;
        this.acquiring?.cancel();
        this.acquiring = undefined;
        const release = this.releaseLock;
        if (!release) return;
        while (this.ownedWork.size > 0) await Promise.all(this.ownedWork);
        if (this.releaseLock === release) {
            this.releaseLock = undefined;
            release();
        }
    }

    /** The stored login's nonce, if it has one. */
    public readNonce(userId: string, deviceId: string): string | undefined {
        try {
            return localStorage.getItem(NONCE_PREFIX + loginKey(userId, deviceId)) || undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * The stored login's nonce, created by the owner before the first checkpoint and kept across reloads and token
     * refreshes. Never copied from the cache.
     * @returns Undefined when this window does not own resume or storage does not keep it.
     */
    public ensureNonce(userId: string, deviceId: string): string | undefined {
        if (!this.isOwner) return undefined;
        const existing = this.readNonce(userId, deviceId);
        if (existing) return existing;
        const nonce = crypto.randomUUID();
        try {
            localStorage.setItem(NONCE_PREFIX + loginKey(userId, deviceId), nonce);
        } catch (error) {
            logger.warn("ResumeSession: could not store the resume nonce", error);
            return undefined;
        }
        return this.readNonce(userId, deviceId) === nonce ? nonce : undefined;
    }

    /** Remove the stored login's nonce. @returns Whether it is gone. */
    private removeNonce(userId: string, deviceId: string): boolean {
        try {
            localStorage.removeItem(NONCE_PREFIX + loginKey(userId, deviceId));
        } catch {
            // Checked below.
        }
        return this.readNonce(userId, deviceId) === undefined;
    }

    /**
     * Fence a session's resume state: whatever it saved can never be resumed again. In the calling task the
     * generation is retired, the nonce removed and the cache's position cleared from memory; then the position is
     * deleted from disk, after any write under way.
     * @param cache - The session's live cache. Without one, or with another session's, the session's whole saved
     *     database is deleted.
     * @throws if neither the nonce nor the saved position could be removed.
     */
    public async invalidate(userId: string, deviceId: string, cache?: SlidingSyncCache): Promise<void> {
        this.generationNumber++;
        const nonceGone = this.removeNonce(userId, deviceId);
        const live = cache && !cache.isClosed && cache.belongsTo(userId, deviceId);
        const deleting = live ? cache.clearResume() : SlidingSyncCache.deleteSession(userId, deviceId);
        try {
            await deleting;
            this.setOrphaned(userId, deviceId, false);
        } catch (error) {
            logger.warn("ResumeSession: could not delete the saved sliding sync position", error);
            this.setOrphaned(userId, deviceId, true);
            if (!nonceGone) throw new Error("Could not fence the sliding sync resume state", { cause: error });
        }
    }

    /** Whether a fenced session's saved rows could not be deleted, so no loader may use them. */
    public isOrphaned(userId: string, deviceId: string): boolean {
        try {
            return localStorage.getItem(ORPHAN_PREFIX + loginKey(userId, deviceId)) !== null;
        } catch {
            return false;
        }
    }

    private setOrphaned(userId: string, deviceId: string, orphaned: boolean): void {
        try {
            if (orphaned) localStorage.setItem(ORPHAN_PREFIX + loginKey(userId, deviceId), "1");
            else localStorage.removeItem(ORPHAN_PREFIX + loginKey(userId, deviceId));
        } catch {
            // The nonce fence still stands.
        }
    }

    /** Ask the next start of this device's session to sync afresh once, without saving a position to resume from. */
    public setFreshStartBypass(userId: string, deviceId: string): boolean {
        try {
            sessionStorage.setItem(BYPASS_PREFIX + loginKey(userId, deviceId), "1");
            return true;
        } catch {
            return false;
        }
    }

    /** Whether this start must sync afresh once. Consumed: only this start does. */
    public consumeFreshStartBypass(userId: string, deviceId: string): boolean {
        try {
            const key = BYPASS_PREFIX + loginKey(userId, deviceId);
            const set = sessionStorage.getItem(key) !== null;
            sessionStorage.removeItem(key);
            return set;
        } catch {
            return false;
        }
    }

    /**
     * Spend this browser session's one automatic recovery from a failed resumed connection.
     * @returns Whether it was still there to spend; false too when it cannot be recorded, so recovery never loops.
     */
    public takeRecoveryRetry(userId: string, deviceId: string): boolean {
        return this.takeOnce(RETRY_PREFIX + loginKey(userId, deviceId));
    }

    /**
     * Spend this browser session's one start that answers a refused saved position by building a new one at once, so
     * the start after it resumes. A connection refused again syncs without saving a position instead.
     * @returns Whether it was still there to spend; false too when it cannot be recorded, so reloading never loops.
     */
    public takeRebuild(userId: string, deviceId: string): boolean {
        return this.takeOnce(REBUILD_PREFIX + loginKey(userId, deviceId));
    }

    /** Record in this browser session that something was done. @returns Whether this was the first time. */
    private takeOnce(key: string): boolean {
        try {
            if (sessionStorage.getItem(key) !== null) return false;
            sessionStorage.setItem(key, "1");
            return sessionStorage.getItem(key) !== null;
        } catch {
            return false;
        }
    }

    /**
     * The device's identity keys, as the SHA-256 of `[ed25519, curve25519]`: a checkpoint never outlives the crypto
     * store it was acknowledged with.
     * @returns Undefined when the keys cannot be read.
     */
    public static async fingerprint(crypto: CryptoApi | undefined): Promise<string | undefined> {
        try {
            const keys = await crypto?.getOwnDeviceKeys();
            if (!keys?.ed25519 || !keys.curve25519) return undefined;
            const bytes = new TextEncoder().encode(JSON.stringify([keys.ed25519, keys.curve25519]));
            const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
            return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
        } catch (error) {
            logger.warn("ResumeSession: could not read the device keys", error);
            return undefined;
        }
    }

    /**
     * The request shape a checkpoint was made with: the shape version, and the settings that change what each
     * room's required state or the extensions ask for.
     */
    public static shape(labs: { retention: boolean }, profileFields: readonly string[] | undefined): string {
        return JSON.stringify({
            version: RESUME_SHAPE_VERSION,
            retention: labs.retention,
            profileFields: [...new Set(profileFields ?? [])].sort(),
        });
    }

    /** Whether a start may resume: anything not affirmatively known rules it out. */
    public isEligible(input: ResumeEligibility): boolean {
        return (
            input.enabled &&
            this.isOwner &&
            !!input.userId &&
            !!input.deviceId &&
            !input.isGuest &&
            input.serverOffersSlidingSync === true &&
            !input.unusable &&
            input.persistentCrypto &&
            !input.lowBandwidth &&
            input.cacheStorage
        );
    }

    /**
     * Decide what this start does, fencing stale resume state before any request when it does not resume.
     * @param input - What decides eligibility.
     * @param slidingSync - Whether sliding sync is used at all.
     * @param resolveContext - Builds the frozen context once eligibility holds, or undefined if it cannot.
     * @param cache - The session's cache, if one is open.
     */
    public async plan(
        input: ResumeEligibility,
        slidingSync: boolean,
        resolveContext: () => Promise<ResumeContext | undefined>,
        cache?: SlidingSyncCache,
    ): Promise<ResumePlan> {
        const generation = this.generationNumber;
        const { userId, deviceId } = input;
        const bypass = !!userId && !!deviceId && this.consumeFreshStartBypass(userId, deviceId);
        if (slidingSync && !bypass && this.isEligible(input)) {
            const context = await resolveContext();
            if (context && this.isCurrent(generation) && this.isOwner) return { kind: "resume", context };
        }
        // Not resuming: no saved position from before may be used later, whatever changed meanwhile. A login without a
        // nonce has none, and keeps the rooms it saved: they still show while an ordinary start waits for the server.
        const mayHavePosition =
            userId && deviceId && (!!this.readNonce(userId, deviceId) || this.isOrphaned(userId, deviceId));
        if (userId && deviceId && (mayHavePosition || bypass)) {
            await this.invalidate(userId, deviceId, cache);
        }
        return { kind: slidingSync ? "ordinary" : "regular" };
    }

    /**
     * The frozen context a checkpoint must match, for the owner only.
     * @returns Undefined when the nonce cannot be kept or the device keys cannot be read.
     */
    public async context(
        baseUrl: string,
        userId: string,
        deviceId: string,
        crypto: CryptoApi | undefined,
        shape: string,
    ): Promise<ResumeContext | undefined> {
        const sessionNonce = this.ensureNonce(userId, deviceId);
        if (!sessionNonce) return undefined;
        const deviceKeyFingerprint = await ResumeSession.fingerprint(crypto);
        if (!deviceKeyFingerprint) return undefined;
        return Object.freeze({ baseUrl, sessionNonce, deviceKeyFingerprint, shape, conn_id: RESUME_CONN_ID });
    }
}
