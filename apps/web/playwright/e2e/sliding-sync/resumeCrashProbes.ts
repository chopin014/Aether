// The page side of resume-crash.spec.ts: barriers that park the app at a chosen point of applying and saving a sliding
// sync response, and probes that report how far it got. Everything here is installed by the test into its own pages;
// nothing of it ships in the app. Until armed it only passes calls through.

/** The points a response can be cut at, in the order they happen. */
export const CUTS = [
    // P0 durable: the response to the request carrying P0 is lost, or never saved.
    "request-sent",
    "reply-before-rust",
    "rust-writes",
    "rust-resolved",
    "between-slices",
    "after-complete",
    "after-post",
    "applied-before-commit",
    "counts-pending",
    "after-room-puts",
    "after-pos-put",
    // P1 durable.
    "idb-complete",
    "successor-processed",
] as const;
export type Cut = (typeof CUTS)[number];

/** The cuts after which the response's position is saved. */
export const P1_CUTS: ReadonlySet<Cut> = new Set(["idb-complete", "successor-processed"]);

/** What the page tells the test: that it parked at a cut, or that it passed a phase. */
export interface ProbeSignal {
    kind: "cut" | "phase" | "early-successor";
    name: string;
    /** Evidence for a cut: what was open or done when it parked. */
    info?: Record<string, unknown>;
    at: number;
}

/** How the test arms the page for one response. */
export interface ProbeArm {
    cut?: Cut;
    /** The position of the response to cut, as the server answered it. */
    targetPos: string;
    /** Report each phase of the target response, for random kills. */
    phases?: boolean;
}

/**
 * Installed with `addInitScript` before the app's own scripts on every page of the context. Wraps IndexedDB so a write
 * transaction of the cache or of the crypto store can be held open, uncommitted, at a cut, and defines
 * `window.__s4a.attach()`, which wraps the live sliding sync connection and cache once the app has started them.
 */
export function installProbes(): void {
    type Signal = (json: string) => Promise<void>;
    interface State {
        arm?: ProbeArm;
        /** The target response once it reached the app, and its extensions object, which identifies it later. */
        target?: { resp: unknown; ext: unknown; roomCalls: number; firstRoomAt?: number };
        inRust: boolean;
        /** The transactions opened while the crypto layer worked on the target response, for a missed cut. */
        seenInRust: string[];
        applied: boolean;
        committing: boolean;
        countsForced: boolean;
        parked?: string;
        attachedTo?: unknown;
        attach: () => boolean;
        setArm: (arm: ProbeArm | undefined) => void;
    }
    const w = window as unknown as {
        __s4a?: State;
        __s4aSignal?: Signal;
        mxMatrixClientPeg?: { get(): unknown };
        mxSlidingSyncManager?: unknown;
    };
    if (w.__s4a) return;

    const signal = (kind: ProbeSignal["kind"], name: string, info?: Record<string, unknown>): void => {
        const message: ProbeSignal = { kind, name, info, at: Date.now() };
        void w.__s4aSignal?.(JSON.stringify(message)).catch(() => undefined);
    };
    const phase = (name: string, info?: Record<string, unknown>): void => {
        if (state.arm?.phases) signal("phase", name, info);
    };
    // Park here for good: the test crashes the page next. Nothing after this await ever runs.
    const park = (name: string, info?: Record<string, unknown>): Promise<never> => {
        state.parked = name;
        signal("cut", name, info);
        return new Promise<never>(() => undefined);
    };
    const cutIs = (name: Cut): boolean => state.arm?.cut === name && !state.parked;

    const state: State = {
        inRust: false,
        seenInRust: [],
        applied: false,
        committing: false,
        countsForced: false,
        attach: () => false,
        setArm: (arm) => {
            state.arm = arm;
            state.target = undefined;
            state.inRust = false;
            state.seenInRust = [];
            state.applied = false;
            state.committing = false;
            state.countsForced = false;
            state.parked = undefined;
        },
    };
    w.__s4a = state;

    // For the start under test only: a saved room whose restore never settles, as when decrypting its saved events
    // never ends. The crypto layer's set-up of the room's encryption is held for good.
    const hangRoom = localStorage.getItem("s4a_hang_restore");
    if (hangRoom) {
        localStorage.removeItem("s4a_hang_restore");
        const poll = setInterval(() => {
            const crypto = (w.mxMatrixClientPeg?.get() as { getCrypto?(): unknown } | undefined)?.getCrypto?.() as
                | { onCryptoEvent?: (room: { roomId: string }, event: unknown) => Promise<void> }
                | undefined;
            if (!crypto?.onCryptoEvent) return;
            clearInterval(poll);
            const original = crypto.onCryptoEvent.bind(crypto);
            crypto.onCryptoEvent = (room, event): Promise<void> => {
                if (room.roomId !== hangRoom) return original(room, event);
                signal("cut", "restore-hung", { room: "target" });
                return new Promise<void>(() => undefined);
            };
            signal("phase", "hang-installed");
        }, 1);
    }

    // Hold a write transaction open, uncommitted, with reads inside it: IndexedDB commits a transaction once no
    // request is left, and an external promise cannot keep it alive.
    const hold = (tx: IDBTransaction): number => {
        const store = tx.objectStore(tx.objectStoreNames[0]);
        let reads = 0;
        const spin = (): void => {
            const request = store.count();
            request.onsuccess = (): void => {
                reads++;
                spin();
            };
        };
        spin();
        return reads;
    };

    interface TaggedTx extends IDBTransaction {
        __s4aKind?: "cache-commit" | "crypto";
        __s4aRoomPuts?: number;
        __s4aWrites?: number;
        __s4aHeld?: boolean;
        __s4aPositionPut?: boolean;
    }
    const originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
        this: IDBDatabase,
        stores: string | string[],
        mode?: IDBTransactionMode,
        options?: IDBTransactionOptions,
    ): IDBTransaction {
        const tx = originalTransaction.call(this, stores, mode, options) as TaggedTx;
        if (state.inRust) {
            // Database names of the sliding sync cache carry the user: keep only their start.
            state.seenInRust.push(
                `${this.name.slice(0, 40)}/${mode ?? "readonly"}/${Array.from(this.objectStoreNames).length}`,
            );
        }
        if (mode !== "readwrite" || !state.arm) return tx;
        if (this.name.startsWith("aether-sliding-sync:") && state.committing) {
            tx.__s4aKind = "cache-commit";
            tx.__s4aRoomPuts = 0;
            tx.addEventListener("complete", () => {
                if (tx.__s4aPositionPut) phase("idb-complete");
            });
        } else if (/matrix-sdk-crypto/.test(this.name) && state.inRust) {
            tx.__s4aKind = "crypto";
            tx.__s4aWrites = 0;
        }
        return tx;
    };

    // The crypto layer ends its transactions with an explicit commit() right after its writes, before their success
    // events: a held transaction must ignore it, or it would commit under the cut.
    const originalCommit = IDBTransaction.prototype.commit;
    IDBTransaction.prototype.commit = function (this: TaggedTx): void {
        if (this.__s4aHeld) return;
        originalCommit.call(this);
    };

    const wrapWrite = (method: "put" | "add"): void => {
        const original = IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method] = function (
            this: IDBObjectStore,
            value: unknown,
            key?: IDBValidKey,
        ): IDBRequest<IDBValidKey> {
            const tx = this.transaction as TaggedTx;
            if (tx.__s4aKind === "cache-commit") {
                if (this.name === "rooms") tx.__s4aRoomPuts!++;
                if (this.name === "meta" && key === "resume" && cutIs("after-room-puts")) {
                    // The rooms are written, the position is not: leave it out and keep the transaction open.
                    tx.__s4aHeld = true;
                    hold(tx);
                    void park("after-room-puts", { roomPuts: tx.__s4aRoomPuts, store: this.name });
                    return {} as IDBRequest<IDBValidKey>;
                }
                const request = original.call(this, value, key);
                if (this.name === "meta" && key === "resume") tx.__s4aPositionPut = true;
                if (this.name === "meta" && key === "resume" && cutIs("after-pos-put")) {
                    request.addEventListener("success", () => {
                        tx.__s4aHeld = true;
                        hold(tx);
                        void park("after-pos-put", { roomPuts: tx.__s4aRoomPuts, posPut: "succeeded" });
                    });
                }
                return request;
            }
            const request = original.call(this, value, key);
            if (state.inRust) state.seenInRust.push(`${method}:${this.name}:${tx.__s4aKind ?? "untagged"}`);
            if (tx.__s4aKind === "crypto") {
                tx.__s4aWrites!++;
                if (cutIs("rust-writes") && !tx.__s4aHeld) {
                    tx.__s4aHeld = true;
                    request.addEventListener("success", () => {
                        hold(tx);
                        void park("rust-writes", {
                            database: (tx.db as IDBDatabase).name.replace(/:.*/, ""),
                            stores: Array.from(tx.objectStoreNames),
                            writes: tx.__s4aWrites,
                        });
                    });
                }
            }
            return request;
        } as never;
    };
    wrapWrite("put");
    wrapWrite("add");

    // Wrap the live connection and cache. Called by the test once the app has started syncing, and again after a
    // restart: each page has its own.
    state.attach = (): boolean => {
        const client = w.mxMatrixClientPeg?.get() as { syncApi?: { slidingSync?: unknown } } | undefined;
        // These are the SDK's and the app's private members, reached only from here.
        const ss = client?.syncApi?.slidingSync as Record<string, (...args: unknown[]) => unknown> | undefined;
        const manager = w.mxSlidingSyncManager as { cache?: Record<string, unknown> } | undefined;
        const cache = manager?.cache;
        if (!ss || !cache) return false;
        if (state.attachedTo === ss) return true;
        state.attachedTo = ss;

        const isTarget = (resp: unknown): boolean =>
            !!state.arm &&
            typeof resp === "object" &&
            resp !== null &&
            (resp as { pos?: unknown }).pos === state.arm.targetPos;

        const emit = ss.emit.bind(ss);
        ss.emit = (event: unknown, ...args: unknown[]): unknown => {
            // Lifecycle "FINISHED" is emitted once the answer reached the app, before anything of it is applied.
            if (event === "SlidingSync.Lifecycle" && args[0] === "FINISHED" && isTarget(args[1])) {
                state.target = { resp: args[1], ext: (args[1] as { extensions?: unknown }).extensions, roomCalls: 0 };
                phase("reply");
            }
            if (event === "SlidingSync.Lifecycle" && args[0] === "COMPLETE" && state.target?.resp === args[1]) {
                phase("complete");
            }
            if (event === "SlidingSync.Applied" && state.target?.resp === args[0]) {
                state.applied = true;
                phase("applied");
            }
            return emit(event, ...args);
        };

        const pre = ss.onPreExtensionsResponse.bind(ss);
        ss.onPreExtensionsResponse = async (ext: unknown): Promise<unknown> => {
            if (!state.target || state.target.ext !== ext) return pre(ext);
            if (cutIs("reply-before-rust")) await park("reply-before-rust", { pos: "target" });
            phase("rust-start");
            state.inRust = true;
            try {
                await pre(ext);
            } finally {
                state.inRust = false;
            }
            phase("rust-done");
            if (cutIs("rust-writes")) {
                // The response held no crypto write to stop in: the cut was missed.
                signal("cut", "missed:rust-writes", { transactions: state.seenInRust.slice(0, 40) });
            }
            if (cutIs("rust-resolved")) await park("rust-resolved", { pos: "target" });
            return undefined;
        };

        const rooms = ss.invokeRoomDataListeners.bind(ss);
        ss.invokeRoomDataListeners = async (roomId: unknown, data: unknown): Promise<unknown> => {
            const target = state.target;
            if (!target || state.applied) return rooms(roomId, data);
            const index = target.roomCalls++;
            if (index === 0) {
                target.firstRoomAt = performance.now();
                phase("rooms");
                const result = await rooms(roomId, data);
                // Use up this slice of time, so the next room waits for the SDK to yield between slices.
                if (cutIs("between-slices")) while (performance.now() - target.firstRoomAt < 17);
                return result;
            }
            if (index === 1 && cutIs("between-slices")) {
                await park("between-slices", {
                    roomIndex: index,
                    sinceFirstRoomMs: Math.round(performance.now() - target.firstRoomAt!),
                });
            }
            return rooms(roomId, data);
        };

        const post = ss.onPostExtensionsResponse.bind(ss);
        ss.onPostExtensionsResponse = async (ext: unknown): Promise<unknown> => {
            if (!state.target || state.target.ext !== ext) return post(ext);
            if (cutIs("after-complete")) await park("after-complete", { pos: "target" });
            await post(ext);
            phase("post-done");
            if (cutIs("after-post")) await park("after-post", { applied: state.applied });
            return undefined;
        };

        const commit = (cache.commitResponse as (...args: unknown[]) => Promise<unknown>).bind(cache);
        cache.commitResponse = async (number: unknown, response: unknown): Promise<unknown> => {
            const pos = (response as { pos?: unknown }).pos;
            if (!state.arm || pos !== state.arm.targetPos || !state.applied) return commit(number, response);
            phase("commit-start");
            if (cutIs("applied-before-commit")) await park("applied-before-commit", { applied: state.applied });
            state.committing = true;
            return commit(number, response);
        };

        const countsSource = cache.countsSource as ((id: string) => unknown) | undefined;
        if (countsSource) {
            cache.countsSource = (id: string): unknown => {
                // Report this room's counts as still being worked out once, so the commit waits on them.
                if (state.committing && cutIs("counts-pending") && !state.countsForced) {
                    state.countsForced = true;
                    return "pending";
                }
                return countsSource(id);
            };
        }
        const drain = cache.drainCounts as (() => Promise<void>) | undefined;
        if (drain) {
            cache.drainCounts = async (): Promise<void> => {
                if (state.committing && cutIs("counts-pending") && state.countsForced) {
                    await park("counts-pending", { forcedPending: true });
                }
                return drain();
            };
        }
        return true;
    };
}

/** Read what the sliding sync cache and the session nonce hold on disk. Runs in a page of the app's origin. */
export async function readDurable(args: { userId: string; deviceId: string; roomIds: string[] }): Promise<{
    pos?: string;
    roomCount?: number;
    nonce: boolean;
    timelines: Record<string, string[]>;
}> {
    const name = `aether-sliding-sync:${args.userId}:${args.deviceId}`;
    const nonce = localStorage.getItem(`aether_sliding_sync_resume_nonce:${args.userId}|${args.deviceId}`) !== null;
    const databases = (await indexedDB.databases?.()) ?? [];
    if (!databases.some((database) => database.name === name)) return { nonce, timelines: {} };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = (): void => resolve(request.result);
        request.onerror = (): void => reject(request.error);
    });
    try {
        if (!db.objectStoreNames.contains("meta")) return { nonce, timelines: {} };
        const tx = db.transaction(["rooms", "meta"], "readonly");
        const get = <T>(request: IDBRequest<T>): Promise<T> =>
            new Promise((resolve, reject) => {
                request.onsuccess = (): void => resolve(request.result);
                request.onerror = (): void => reject(request.error);
            });
        const resume = (await get(tx.objectStore("meta").get("resume"))) as
            | { pos?: string; roomIds?: string[] }
            | undefined;
        const timelines: Record<string, string[]> = {};
        for (const roomId of args.roomIds) {
            const room = (await get(tx.objectStore("rooms").get(roomId))) as
                | { timeline?: { event_id?: string }[] }
                | undefined;
            timelines[roomId] = (room?.timeline ?? []).map((event) => event.event_id ?? "");
        }
        return { pos: resume?.pos, roomCount: resume?.roomIds?.length, nonce, timelines };
    } finally {
        db.close();
    }
}
