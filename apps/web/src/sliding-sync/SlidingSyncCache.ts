import { EventType, type IMinimalEvent, type MatrixEvent, type SyncUserProfile } from "matrix-js-sdk/src/matrix";
import { type MSC3575RoomData, type SlidingSyncSnapshot } from "matrix-js-sdk/src/sliding-sync";

import { logger } from "matrix-js-sdk/src/logger";

import {
    RESUME_SHAPE_VERSION,
    type CheckpointResponse,
    type ResumeContext,
    type ResumeCheckpoint,
    validCheckpoint,
    validLists,
} from "./ResumeCheckpoint";
import { type SavedLedger, trimSavedLedger } from "./notification-counts/RoomCountLedger";

type RoomEventJson = NonNullable<MSC3575RoomData["timeline"]>[number];

/** What is kept of one room, merged from every response that described it. */
interface CachedRoom {
    roomId: string;
    summary: Partial<
        Pick<
            MSC3575RoomData,
            | "name"
            | "heroes"
            | "joined_count"
            | "invited_count"
            | "notification_count"
            | "highlight_count"
            | "bump_stamp"
            | "is_dm"
        >
    >;
    /** The room's current state, by type and state key. */
    state: Record<string, RoomEventJson>;
    /** The newest events, oldest first. */
    timeline: RoomEventJson[];
    /** The token for history before `timeline`, when `timeline` starts where a server response started. */
    prevBatch: string | null;
    /** Oldest retained event when its backwards token needs repair. */
    anchor?: string;
    /** Room account data, by type. */
    accountData: Record<string, IMinimalEvent>;
    /** Receipts by reader, type and thread. Legacy rows have only the current user's receipts. */
    receipts: Record<string, { reader?: string; eventId: string; type: string; threadId?: string; ts: number }>;
    /** What the room's notification counts were worked out from, when they are worked out on this device. */
    counts?: SavedLedger;
}

/**
 * Gives a room's notification count ledger to save: undefined when there is none, "pending" while its counts are
 * being worked out, and "unfinished" when they never will be, such as once sync stopped half way through a response.
 * A room is never written with a ledger that does not match it: its last written record stands instead.
 */
export type CountsSource = (roomId: string) => SavedLedger | undefined | "pending" | "unfinished";

const SCHEMA_VERSION = 2;
const DATABASE_PREFIX = "aether-sliding-sync:";
const ROOMS = "rooms";
const META = "meta";

/** Events kept per room. Enough to open it showing a screenful while the session starts. */
const TIMELINE_LIMIT = 30;
/** Rooms beyond this many, by recent activity, keep only their latest event: enough for the room list. */
const ROOMS_WITH_HISTORY = 300;
/** Events of a quiet room's notification count ledger that are kept. */
const QUIET_ROOM_COUNT_EVENTS = 30;
/** How long changes are held before being written together. */
const WRITE_DELAY_MS = 1500;
/** How long a deletion waits for other windows to close the database before failing. */
const BLOCKED_DELETION_MS = 5000;

/** What a session saved, read in one transaction before anything is checked against the current session. */
export interface SavedRows {
    rooms: CachedRoom[];
    accountData: IMinimalEvent[] | undefined;
    resume: ResumeCheckpoint | undefined;
    profiles: Map<string, SyncUserProfile> | undefined;
}

function stateKeyOf(event: RoomEventJson): string | undefined {
    return "state_key" in event && typeof event.state_key === "string"
        ? `${event.type}\u0000${event.state_key}`
        : undefined;
}

function validRoom(room: CachedRoom): boolean {
    return (
        !!room &&
        typeof room.roomId === "string" &&
        !!room.state &&
        !!room.accountData &&
        !!room.receipts &&
        Array.isArray(room.timeline) &&
        room.timeline.every((event) => typeof event?.event_id === "string") &&
        (room.prevBatch !== null ? typeof room.prevBatch === "string" : room.anchor === room.timeline[0]?.event_id)
    );
}

function updateBoundary(room: CachedRoom): void {
    room.anchor = room.prevBatch ? undefined : room.timeline[0]?.event_id;
    const kept = new Set(room.timeline.map((event) => event.event_id));
    for (const [key, receipt] of Object.entries(room.receipts)) {
        if (receipt.reader && !kept.has(receipt.eventId)) delete room.receipts[key];
    }
}

const redactionFields = new Map<string, string[]>([
    [EventType.RoomMember, ["membership"]],
    [EventType.RoomJoinRules, ["join_rule"]],
    [
        EventType.RoomPowerLevels,
        ["ban", "events", "events_default", "kick", "redact", "state_default", "users", "users_default"],
    ],
]);

/** Match the SDK's retained state fields without mutating the live event or storing decrypted content. */
function applyRedactions(room: CachedRoom, events: RoomEventJson[]): void {
    for (const event of events) {
        if (event.type !== EventType.RoomRedaction) continue;
        const target = ("redacts" in event && event.redacts) || event.content.redacts;
        if (typeof target !== "string") continue;
        const redact = (original: RoomEventJson): RoomEventJson => {
            if (original.event_id !== target) return original;
            const keys = redactionFields.get(original.type) ?? [];
            return {
                type: original.type,
                event_id: original.event_id,
                sender: original.sender,
                origin_server_ts: original.origin_server_ts,
                ...("state_key" in original && { state_key: original.state_key }),
                content: Object.fromEntries(Object.entries(original.content).filter(([key]) => keys.includes(key))),
                // As the SDK does, the rest of unsigned stays, such as a thread root's bundled thread summary.
                unsigned: { ...original.unsigned, redacted_because: { ...event, unsigned: event.unsigned ?? {} } },
            };
        };
        room.timeline = room.timeline.map(redact);
        for (const [key, state] of Object.entries(room.state)) room.state[key] = redact(state);
    }
}

/** Delete a database, failing if other windows keep it open for too long. */
function deleteDatabase(name: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        let timer: ReturnType<typeof setTimeout> | undefined;
        request.onsuccess = (): void => {
            clearTimeout(timer);
            resolve();
        };
        request.onerror = (): void => {
            clearTimeout(timer);
            reject(request.error);
        };
        request.onblocked = (): void => {
            timer ??= setTimeout(() => reject(new Error(`Deleting ${name} is blocked`)), BLOCKED_DELETION_MS);
        };
    });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = (): void => resolve(request.result);
        request.onerror = (): void => reject(request.error);
    });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = (): void => resolve();
        transaction.onabort = (): void =>
            reject(transaction.error ?? new DOMException("Transaction aborted", "AbortError"));
    });
}

/**
 * Keeps, on this device, what sliding sync last told us about each room and the account, so the next start can
 * show the rooms straight away and only then ask the server what changed.
 *
 * It keeps what a regular sync's cache keeps: room state, the newest events exactly as the server sent them
 * (encrypted events stay encrypted), unread counts, account data and the user's own receipts. Rooms the user leaves
 * are dropped. The data lives in one IndexedDB database per session, deleted with the session's other stores on
 * logout ({@link deleteAll}).
 */
export class SlidingSyncCache {
    /** Caches in use in this window, so deleting the saved data can stop them first. */
    private static readonly live = new Set<SlidingSyncCache>();
    /** A deletion under way, which caches created meanwhile wait for. */
    private static deletion?: Promise<void>;

    private readonly rooms = new Map<string, CachedRoom>();
    private readonly accountData = new Map<string, IMinimalEvent>();
    private readonly dirtyRooms = new Set<string>();
    private readonly removedRooms = new Set<string>();
    /**
     * Rooms changed by the sync response being applied. They are written once it all is, so a saved room never has
     * a response's events without its receipts and counts; until then the room's last written record stands.
     */
    private readonly heldRooms = new Set<string>();
    private inResponse = false;
    private responseNumber = 0;
    private responseGeneration = 0;
    private committing = false;
    private resume?: ResumeCheckpoint;
    private profiles = new Map<string, SyncUserProfile>();
    private readonly verified = new Set<string>();
    private readonly stripped = new Set<string>();
    private stickyUntil = 0;
    private generation = 0;
    private failed = false;
    private drainCounts?: () => Promise<void>;
    // A later local publication during a transaction must remain dirty even in the same response.
    private readonly revisions = new Map<string, { response: number }>();
    private accountRevision = 0;
    private countsSource?: CountsSource;
    private loadedCounts: ReadonlyMap<string, SavedLedger> = new Map();
    private accountDataDirty = false;
    private database?: Promise<IDBDatabase | null>;
    // The database once open, so a write can be started in the calling task.
    private openDatabase?: IDBDatabase;
    private writeTimer?: ReturnType<typeof setTimeout>;
    private writing: Promise<void> = Promise.resolve();
    private loadedRoomIds: ReadonlySet<string> = new Set();
    // The snapshot handed to the SDK. It applies some rooms in the background, reading each at its turn, so a room
    // dropped from here before then is never shown.
    private loadedSnapshot?: SlidingSyncSnapshot;
    private disposed = false;
    // The deletion under way when this cache was created, which it waits for before opening its database. Caches
    // that exist when a deletion starts are stopped by it instead, so they never wait for it.
    private deletionUnderWay?: Promise<void>;

    // The saved rows as first read, before they are adopted for this session.
    private savedRows?: Promise<SavedRows | null>;
    private adopted = false;

    /**
     * @param userId - Whose session this is.
     * @param deviceId - The session's device.
     * @param context - Only supplied by the exclusive session owner when checkpointing. Can also be given once, on
     *     {@link adopt}, after the rows were read.
     */
    public constructor(
        private readonly userId: string,
        private readonly deviceId: string,
        private context?: ResumeContext,
    ) {
        SlidingSyncCache.live.add(this);
        this.deletionUnderWay = SlidingSyncCache.deletion;
    }

    /** Whether this cache keeps the given session's rooms. */
    public belongsTo(userId: string, deviceId: string): boolean {
        return this.userId === userId && this.deviceId === deviceId;
    }

    /** The database name for a session. */
    public static databaseName(userId: string, deviceId: string): string {
        return `${DATABASE_PREFIX}${userId}:${deviceId}`;
    }

    /**
     * Delete every session's saved sliding sync data, such as on logout. Caches in use stop first and drop what they
     * had yet to write, so nothing is written back afterwards. Caches in other windows stop when their database is
     * deleted.
     */
    public static deleteAll(): Promise<void> {
        // The caches in use stop at once, so none writes again. Deletions follow one another, and caches created
        // from now on wait for this one before opening their database.
        const live = [...SlidingSyncCache.live];
        const names = new Set(live.map((cache) => SlidingSyncCache.databaseName(cache.userId, cache.deviceId)));
        const stopping = Promise.all(live.map((cache) => cache.invalidate()));
        const deletion = (SlidingSyncCache.deletion ?? Promise.resolve()).then(async () => {
            await stopping;
            await SlidingSyncCache.deleteDatabases(names);
        });
        const finished = deletion.catch(() => undefined);
        SlidingSyncCache.deletion = finished;
        void finished.then(() => {
            if (SlidingSyncCache.deletion === finished) SlidingSyncCache.deletion = undefined;
        });
        return deletion;
    }

    /**
     * Delete one session's saved data, such as when its resume state is fenced with no cache open. Its caches in
     * use in this window stop first, dropping what they had yet to write.
     * @throws if the database could not be deleted, such as when another window keeps it open.
     */
    public static deleteSession(userId: string, deviceId: string): Promise<void> {
        const name = SlidingSyncCache.databaseName(userId, deviceId);
        const live = [...SlidingSyncCache.live].filter(
            (cache) => SlidingSyncCache.databaseName(cache.userId, cache.deviceId) === name,
        );
        const stopping = Promise.all(live.map((cache) => cache.invalidate()));
        const deletion = (SlidingSyncCache.deletion ?? Promise.resolve()).then(async () => {
            await stopping;
            if (typeof indexedDB === "undefined") return;
            await deleteDatabase(name);
        });
        const finished = deletion.catch(() => undefined);
        SlidingSyncCache.deletion = finished;
        void finished.then(() => {
            if (SlidingSyncCache.deletion === finished) SlidingSyncCache.deletion = undefined;
        });
        return deletion;
    }

    private static async deleteDatabases(names: Set<string>): Promise<void> {
        if (typeof indexedDB === "undefined") return;
        try {
            for (const { name } of (await indexedDB.databases?.()) ?? []) {
                if (name?.startsWith(DATABASE_PREFIX)) names.add(name);
            }
        } catch (error) {
            // Without enumeration, the databases known in this window are still deleted.
            logger.warn("SlidingSyncCache: could not list saved databases", error);
        }
        await Promise.all([...names].map((name) => deleteDatabase(name)));
    }

    /**
     * Read what the last session saved, in the form the SDK restores before its first sliding sync request.
     * @returns The saved rooms and account data, or null when nothing usable is saved.
     */
    public async load(): Promise<SlidingSyncSnapshot | null> {
        return this.adopt(this.context);
    }

    /**
     * Read everything the last session saved in one transaction, without checking it against this session yet, so
     * the read can start before crypto is ready. Read once: later calls share it.
     * @returns The rows, or null when nothing could be read.
     */
    public read(): Promise<SavedRows | null> {
        this.savedRows ??= this.readRows();
        return this.savedRows;
    }

    /**
     * Whether the rows read early hold rooms to show, as an ordinary start would show them. Checked without any session
     * context: a resuming start checks them again when it adopts them.
     */
    public async hasUsableRows(): Promise<boolean> {
        const rows = await this.read().catch(() => null);
        return !this.disposed && !!rows && rows.rooms.length > 0;
    }

    private async readRows(): Promise<SavedRows | null> {
        const database = await this.open();
        if (!database || this.disposed) return null;
        const transaction = database.transaction([ROOMS, META], "readonly");
        const [rooms, accountData, resume, profiles] = await Promise.all([
            requestToPromise(transaction.objectStore(ROOMS).getAll() as IDBRequest<CachedRoom[]>),
            requestToPromise(transaction.objectStore(META).get("accountData") as IDBRequest<IMinimalEvent[]>),
            requestToPromise(transaction.objectStore(META).get("resume") as IDBRequest<ResumeCheckpoint | undefined>),
            requestToPromise(
                transaction.objectStore(META).get("profiles") as IDBRequest<Map<string, SyncUserProfile> | undefined>,
            ),
        ]);
        return { rooms, accountData, resume, profiles };
    }

    /**
     * Take the rows read by {@link read} for this session, checked against its context. Rows that do not match a
     * checkpointing session are deleted, every store, and nothing is shown. Without a context the rows are only
     * shown, as an ordinary presentation cache, and never become a checkpoint. Adopted once.
     * @param context - The owner's frozen context, when this session checkpoints.
     * @returns The snapshot to show, or null when nothing usable is saved.
     */
    public async adopt(context: ResumeContext | undefined): Promise<SlidingSyncSnapshot | null> {
        if (this.adopted) throw new Error("Saved rows were already adopted");
        this.adopted = true;
        if (context && this.context && context !== this.context) throw new Error("Cache context mismatch");
        this.context = context;
        const generation = this.generation;
        let rows: SavedRows | null;
        try {
            rows = await this.read();
        } catch (error) {
            if (this.context) await this.clearResume();
            logger.warn("SlidingSyncCache: could not read saved rooms", error);
            return null;
        }
        if (!rows || this.disposed || generation !== this.generation) return null;
        const database = await this.open();
        if (!database || this.disposed) return null;
        try {
            const { rooms, resume, profiles } = rows;
            const meta = rows.accountData;
            if (this.context && resume !== undefined) {
                const ids = new Set(rooms.map((room) => room.roomId));
                if (
                    validCheckpoint(resume, this.context, this.userId, this.deviceId, ids) &&
                    Array.isArray(meta) &&
                    profiles instanceof Map &&
                    rooms.every(validRoom)
                ) {
                    this.resume = resume;
                    this.profiles = profiles;
                    for (const id of ids) this.verified.add(id);
                } else {
                    // Do not expose mismatched rows as a presentation cache on a later attempt.
                    this.resume = undefined;
                    const discard = database.transaction([ROOMS, META], "readwrite");
                    discard.objectStore(ROOMS).clear();
                    discard.objectStore(META).clear();
                    await transactionDone(discard);
                    return null;
                }
            }
            if (this.disposed || generation !== this.generation) return null;
            for (const room of rooms) if (!this.rooms.has(room.roomId)) this.rooms.set(room.roomId, room);
            for (const event of meta ?? [])
                if (!this.accountData.has(event.type)) this.accountData.set(event.type, event);
            this.loadedRoomIds = new Set(rooms.map((room) => room.roomId));
            this.loadedCounts = new Map(
                rooms.filter((room) => room.counts).map((room) => [room.roomId, room.counts!] as const),
            );
            if (rooms.length > 0 || this.resume) this.loadedSnapshot = this.snapshot(rooms);
            // The first response on a fresh connection supplies the global account data for the new base.
            if (this.context && !this.resume) this.accountData.clear();
            return this.loadedSnapshot ?? null;
        } catch (error) {
            if (this.context) await this.clearResume();
            logger.warn("SlidingSyncCache: could not read saved rooms", error);
            return null;
        }
    }

    /** Whether this cache has stopped, such as because its saved data was deleted at logout. */
    public get isClosed(): boolean {
        return this.disposed;
    }

    /** The rooms {@link load} found saved. */
    public get restoredRoomIds(): ReadonlySet<string> {
        return this.loadedRoomIds;
    }

    /** The notification count ledgers {@link load} found saved, by room. */
    public get restoredCounts(): ReadonlyMap<string, SavedLedger> {
        return this.loadedCounts;
    }

    /** Where to read each room's notification count ledger from when saving it. */
    public setCountsSource(source: CountsSource | undefined, drain?: () => Promise<void>): void {
        this.drainCounts = drain;
        this.countsSource = source;
    }

    /**
     * Save a room's notification count ledger again, read from the {@link setCountsSource} when written.
     * @param roomId - The room.
     */
    public observeCounts(roomId: string): void {
        if (this.disposed || !this.rooms.has(roomId)) return;
        this.markRoom(roomId);
    }

    /** Hold writes until endResponse, or commitResponse with the returned sequence in checkpoint mode. */
    public beginResponse(): number {
        if (this.context && this.inResponse) throw new Error("Previous response has not committed");
        this.responseGeneration = this.generation;
        this.inResponse = true;
        return ++this.responseNumber;
    }

    /** The sync response is applied, receipts included: the rooms it changed can be written. */
    public endResponse(): void {
        if (this.context) throw new Error("Use commitResponse for checkpointed sync");
        this.inResponse = false;
        if (this.heldRooms.size === 0) return;
        this.heldRooms.clear();
        this.scheduleWrite();
    }

    /**
     * Merge what a response said about a room.
     * @param roomId - The room.
     * @param data - The room's data in the response.
     */
    public observeRoomData(roomId: string, data: MSC3575RoomData): void {
        if (this.disposed) return;
        if (this.context && data.initial) {
            // A presentation row from an older connection cannot supply missing state for the new base.
            this.rooms.delete(roomId);
            this.verified.add(roomId);
            this.stripped.delete(roomId);
        }
        const room: CachedRoom = this.rooms.get(roomId) ?? {
            roomId,
            summary: {},
            state: {},
            timeline: [],
            prevBatch: null,
            accountData: {},
            receipts: {},
        };
        for (const key of [
            "name",
            "heroes",
            "joined_count",
            "invited_count",
            "notification_count",
            "highlight_count",
            "bump_stamp",
            "is_dm",
        ] as const) {
            if (data[key] !== undefined) (room.summary as Record<string, unknown>)[key] = data[key];
        }
        let timeline = data.timeline ?? [];
        if (this.context) {
            const seen = new Set<string>();
            timeline = timeline.filter(({ event_id: id }) => !seen.has(id) && seen.add(id));
            timeline = timeline.map((event) => this.withoutSticky(event));
        }
        if (data.invite_state || (this.context && "knock_state" in data)) {
            // Invites are not kept: the server sends them at once, and one declined elsewhere must not linger.
            this.forgetRooms([roomId]);
            if (this.context) this.stripped.add(roomId);
            return;
        }
        const state = data.required_state ?? [];
        // Replayed timeline state can predate the required state already held for the same event range.
        const fresh = data.limited || data.initial || data.expanded_timeline || data.unstable_expanded_timeline;
        const known =
            timeline.length && (this.context || !fresh)
                ? new Set(room.timeline.map((event) => event.event_id))
                : undefined;
        const additions = known ? timeline.filter((event) => !known.has(event.event_id)) : timeline;
        const events = this.context
            ? [...additions, ...state.map((event) => this.withoutSticky(event))]
            : [...state, ...timeline];
        for (const event of events) {
            const key = stateKeyOf(event);
            if (key) room.state[key] = event;
        }

        if (timeline.length > 0 || (this.context && data.limited)) {
            if (fresh) {
                // A fresh view of the room's newest events: it replaces what was kept.
                room.timeline = timeline.slice(-TIMELINE_LIMIT);
                room.prevBatch = timeline.length <= TIMELINE_LIMIT ? (data.prev_batch ?? null) : null;
            } else {
                room.timeline.push(...additions);
                if (room.timeline.length > TIMELINE_LIMIT) {
                    // History before the kept events is no longer where the token points.
                    room.timeline = room.timeline.slice(-TIMELINE_LIMIT);
                    room.prevBatch = null;
                }
            }
        }

        if (this.context) {
            applyRedactions(room, timeline);
            updateBoundary(room);
            const membership = room.state[`${EventType.RoomMember}\u0000${this.userId}`]?.content.membership;
            if (membership === "invite" || membership === "knock") {
                this.forgetRooms([roomId]);
                this.stripped.add(roomId);
                return;
            }
        }
        if (this.hasLeft(room)) {
            this.forgetRooms([roomId]);
            return;
        }
        this.rooms.set(roomId, room);
        this.markRoom(roomId);
    }

    /**
     * Keep a global account data event.
     * @param event - The event.
     */
    public observeAccountData(event: MatrixEvent): void {
        if (this.disposed) return;
        this.accountData.set(event.getType(), { type: event.getType(), content: event.getContent() });
        this.accountDataDirty = true;
        this.accountRevision++;
        this.scheduleWrite();
    }

    /**
     * Keep a room account data event, such as the fully-read marker or a manual unread flag.
     * @param roomId - The room.
     * @param event - The event.
     */
    public observeRoomAccountData(roomId: string, event: MatrixEvent): void {
        const room = this.rooms.get(roomId);
        if (this.disposed || !room) return;
        room.accountData[event.getType()] = { type: event.getType(), content: event.getContent() };
        this.markRoom(roomId);
    }

    /**
     * Keep own receipts and, for resume, other readers' markers on retained events.
     * @param roomId - The room.
     * @param event - An `m.receipt` event.
     */
    public observeReceipt(roomId: string, event: MatrixEvent): void {
        const room = this.rooms.get(roomId);
        if (this.disposed || !room || event.getType() !== EventType.Receipt) return;
        let changed = false;
        const content =
            event.getContent<Record<string, Record<string, Record<string, { ts?: number; thread_id?: string }>>>>();
        for (const [eventId, byType] of Object.entries(content)) {
            for (const [type, byUser] of Object.entries(byType ?? {})) {
                for (const [reader, receipt] of Object.entries(byUser ?? {})) {
                    if (!receipt || (!this.context && reader !== this.userId)) continue;
                    const key =
                        `${type}\u0000${receipt.thread_id ?? ""}` + (reader === this.userId ? "" : `\u0000${reader}`);
                    const ts = receipt.ts ?? 0;
                    if ((room.receipts[key]?.ts ?? -1) > ts) continue;
                    if (reader !== this.userId && !room.timeline.some((event) => event.event_id === eventId)) {
                        if (!room.receipts[key]) continue;
                        delete room.receipts[key];
                    } else {
                        room.receipts[key] = {
                            eventId,
                            type,
                            threadId: receipt.thread_id,
                            ts,
                            ...(reader !== this.userId && { reader }),
                        };
                    }
                    changed = true;
                }
            }
        }
        if (changed) this.markRoom(roomId);
    }

    /**
     * Drop rooms, such as ones the server no longer lists for the user.
     * @param roomIds - The rooms.
     */
    public forgetRooms(roomIds: Iterable<string>): void {
        for (const roomId of roomIds) {
            this.rooms.delete(roomId);
            this.verified.delete(roomId);
            this.stripped.delete(roomId);
            if (this.context) this.revisions.set(roomId, { response: this.responseNumber });
            this.dirtyRooms.delete(roomId);
            this.heldRooms.delete(roomId);
            this.removedRooms.add(roomId);
            delete this.loadedSnapshot?.rooms[roomId];
        }
        this.scheduleWrite();
    }

    /** The rooms whose rows are kept now, joined ones and any still waiting to be confirmed or dropped. */
    public get roomIds(): ReadonlySet<string> {
        return new Set(this.rooms.keys());
    }

    /** The position validated with the loaded rows, or the last successfully committed position. */
    public get checkpoint(): ResumeCheckpoint | undefined {
        return this.resume;
    }

    /** Profiles restored from the same transaction as the rooms and position. */
    public get restoredProfiles(): ReadonlyMap<string, SyncUserProfile> {
        return this.profiles;
    }

    /** Event for which the first back-page needs a new history token. */
    public historyAnchor(roomId: string): string | undefined {
        return this.rooms.get(roomId)?.anchor;
    }

    /** Fence a rejected or incompatible session immediately, then remove its position after any active writer. */
    public clearResume(): Promise<void> {
        this.resume = undefined;
        this.generation++;
        this.verified.clear();
        this.accountData.clear();
        this.profiles = new Map();
        const clearing = this.writing.then(() => this.deletePosition());
        this.writing = clearing.catch(() => undefined);
        return clearing;
    }

    private async deletePosition(): Promise<void> {
        const database = await this.open();
        if (!database) throw new Error("Cannot invalidate sliding sync position");
        const transaction = database.transaction(META, "readwrite");
        transaction.objectStore(META).delete("resume");
        await transactionDone(transaction);
    }

    private noteSticky(ttl: number | undefined): void {
        const expiry = typeof ttl === "number" && Number.isFinite(ttl) ? Date.now() + Math.max(0, ttl) : Infinity;
        this.stickyUntil = Math.max(this.stickyUntil, expiry);
    }

    private withoutSticky(event: RoomEventJson): RoomEventJson {
        if (!("msc4354_sticky" in event)) return event;
        this.noteSticky(event.unsigned?.msc4354_sticky_duration_ttl_ms);
        // A restored timeline must never restart a sticky event's lifetime.
        const copy: RoomEventJson = { ...event };
        Reflect.deleteProperty(copy, "msc4354_sticky");
        return copy;
    }

    /** Finish the numbered response after Applied. The next poll must await this promise. */
    public async commitResponse(number: number, response: CheckpointResponse): Promise<void> {
        if (
            !this.context ||
            this.disposed ||
            this.failed ||
            !this.inResponse ||
            this.committing ||
            this.generation !== this.responseGeneration ||
            number !== this.responseNumber
        )
            throw new Error("Unexpected sliding sync response");
        this.committing = true;
        try {
            for (const event of response.stickyEvents ?? [])
                this.noteSticky(event.unsigned?.msc4354_sticky_duration_ttl_ms);
            if (response.profiles) this.profiles = response.profiles;
            const eligible =
                response.reconciled &&
                validLists(response.lists, !this.resume) &&
                this.stripped.size === 0 &&
                this.stickyUntil <= Date.now() &&
                this.verified.size === this.rooms.size;
            if (eligible) {
                await this.enqueueWrite(response);
            } else {
                // Before full coverage, continue with ordinary delayed presentation writes only.
                if (this.resume || number === 1) {
                    this.resume = undefined;
                    await this.writing;
                    await this.deletePosition();
                }
                if (this.hasPendingWrites()) this.scheduleWrite();
            }
        } finally {
            this.heldRooms.clear();
            this.inResponse = false;
            this.committing = false;
        }
    }

    private enqueueWrite(response?: CheckpointResponse): Promise<void> {
        const generation = this.generation;
        const sequence = this.responseNumber;
        const write = this.writing.then(async () => {
            if (!response && (this.inResponse || sequence !== this.responseNumber)) return;
            try {
                await this.writeCheckpoint(generation, sequence, response);
            } catch (error) {
                this.failed = true;
                this.resume = undefined;
                if (!this.disposed) await this.deletePosition();
                throw error;
            }
        });
        this.writing = write.catch(() => undefined);
        return write;
    }

    private async writeCheckpoint(generation: number, sequence: number, response?: CheckpointResponse): Promise<void> {
        const context = this.context;
        const database = await this.open();
        if (!context || !database || this.failed) throw new Error("Sliding sync storage unavailable");
        if (!response && (this.inResponse || sequence !== this.responseNumber)) return;
        const replace = !!response && !this.resume;
        if (replace) {
            for (const id of this.rooms.keys()) this.markRoom(id);
        }
        this.trimQuietRooms();
        // The SDK waits for this response, so no later position can pass a room still waiting for counts.
        for (;;) {
            if (!response && (this.inResponse || sequence !== this.responseNumber)) return;
            if (this.disposed || generation !== this.generation) throw new Error("Checkpoint cancelled");
            let pending = false;
            for (const id of this.dirtyRooms) {
                const saved = this.countsSource?.(id);
                if (saved === "unfinished") throw new Error("Unfinished notification counts");
                if (saved === "pending") {
                    pending = true;
                    break;
                }
                if (saved) this.rooms.get(id)!.counts = saved;
            }
            if (!pending) break;
            if (this.drainCounts) await this.drainCounts();
            else await new Promise((resolve) => setTimeout(resolve, 0));
        }

        const changes = new Map(this.revisions);
        const accountRevision = this.accountRevision;
        const checkpoint = response && {
            baseUrl: context.baseUrl,
            sessionNonce: context.sessionNonce,
            deviceKeyFingerprint: context.deviceKeyFingerprint,
            shape: context.shape,
            conn_id: context.conn_id,
            userId: this.userId,
            deviceId: this.deviceId,
            version: RESUME_SHAPE_VERSION,
            lists: response.lists,
            pos: response.pos,
            savedAt: Date.now(),
            roomIds: [...this.rooms.keys()],
        };
        if (checkpoint && !validCheckpoint(checkpoint, context, this.userId, this.deviceId, this.verified)) {
            throw new Error("Invalid checkpoint");
        }
        const transaction = database.transaction([ROOMS, META], "readwrite", { durability: "strict" });
        const done = transactionDone(transaction);
        try {
            const rooms = transaction.objectStore(ROOMS);
            const meta = transaction.objectStore(META);
            if (replace) rooms.clear();
            for (const [id, revision] of changes) {
                if (revision.response > sequence) throw new Error("Room from a later response");
                const room = this.rooms.get(id);
                if (room) rooms.put(room);
                else rooms.delete(id);
            }
            if (replace || this.accountDataDirty) meta.put([...this.accountData.values()], "accountData");
            if (checkpoint) {
                if (replace || response?.profiles) meta.put(this.profiles, "profiles");
                meta.put(checkpoint, "resume");
            } else if (!this.resume) {
                meta.delete("resume");
            }
        } catch (error) {
            // A synchronous clone/serialization error does not abort earlier puts by itself.
            transaction.abort();
            await done.catch(() => undefined);
            throw error;
        }
        await done;
        if (this.disposed || generation !== this.generation) throw new Error("Checkpoint cancelled");
        if (checkpoint) this.resume = checkpoint;
        for (const [id, revision] of changes) {
            if (this.revisions.get(id) !== revision) continue;
            this.revisions.delete(id);
            this.dirtyRooms.delete(id);
            this.removedRooms.delete(id);
        }
        if (this.accountRevision === accountRevision) this.accountDataDirty = false;
        if (this.hasPendingWrites()) this.scheduleWrite();
    }

    /** Write pending changes now. */
    public async flush(): Promise<void> {
        if (this.writeTimer !== undefined) clearTimeout(this.writeTimer);
        this.writeTimer = undefined;
        if (this.context) {
            if (this.inResponse || this.disposed || this.failed || !this.hasPendingWrites()) return this.writing;
            return this.enqueueWrite();
        }
        this.writing = this.writing.then(() => this.write());
        return this.writing;
    }

    /** Write pending changes, then stop accepting more. */
    public async dispose(): Promise<void> {
        if (this.disposed) return;
        try {
            await this.flush();
        } finally {
            this.disposed = true;
            SlidingSyncCache.live.delete(this);
            const database = await this.database;
            database?.close();
        }
    }

    /**
     * Stop for good without writing anything more, such as when the saved data is being deleted or the rooms
     * applied so far must be discarded. Pending changes are dropped and a write already under way is waited for,
     * so it cannot land after the deletion.
     */
    public async invalidate(): Promise<void> {
        this.resume = undefined;
        this.generation++;
        this.disposed = true;
        SlidingSyncCache.live.delete(this);
        if (this.writeTimer !== undefined) clearTimeout(this.writeTimer);
        this.writeTimer = undefined;
        this.dirtyRooms.clear();
        this.removedRooms.clear();
        this.heldRooms.clear();
        this.accountDataDirty = false;
        this.rooms.clear();
        this.accountData.clear();
        await this.writing.catch(() => undefined);
        const database = await this.database;
        database?.close();
    }

    private snapshot(rooms: CachedRoom[]): SlidingSyncSnapshot {
        const snapshot: Required<Omit<SlidingSyncSnapshot, "priorityRoomIds">> = {
            rooms: {},
            accountData: [...this.accountData.values()],
            roomAccountData: {},
            receipts: {},
        };
        for (const room of rooms) {
            const prevBatch = room.prevBatch ?? undefined;
            snapshot.rooms[room.roomId] = {
                ...room.summary,
                // Without a token the timeline is shown without older history until the server's first response
                // reaches back to it, which brings a token.
                limited: prevBatch !== undefined,
                prev_batch: prevBatch,
                required_state: Object.values(room.state),
                timeline: room.timeline,
            } as MSC3575RoomData;
            const accountData = Object.values(room.accountData);
            if (accountData.length > 0) snapshot.roomAccountData[room.roomId] = accountData;
            const receipts = Object.values(room.receipts);
            if (receipts.length > 0) {
                // Receipts of one reader on one event and type in different threads, such as unthreaded and `main`,
                // would overwrite each other in one event: each further one goes in an event of its own.
                const contents: Record<string, Record<string, Record<string, { ts: number; thread_id?: string }>>>[] = [
                    {},
                ];
                for (const { eventId, type, threadId, ts, reader } of receipts) {
                    if (reader && !this.context) continue;
                    const user = reader ?? this.userId;
                    let content = contents.find((free) => !free[eventId]?.[type]?.[user]);
                    if (!content) contents.push((content = {}));
                    ((content[eventId] ??= {})[type] ??= {})[user] = {
                        ts,
                        ...(threadId ? { thread_id: threadId } : {}),
                    };
                }
                const events = contents.map((content) => ({ type: EventType.Receipt, content }));
                snapshot.receipts[room.roomId] = events.length === 1 ? events[0] : events;
            }
        }
        return snapshot;
    }

    private hasLeft(room: CachedRoom): boolean {
        const membership = room.state[`${EventType.RoomMember}\u0000${this.userId}`]?.content?.membership;
        return membership === "leave" || membership === "ban";
    }

    private markRoom(roomId: string): void {
        if (this.context) this.revisions.set(roomId, { response: this.responseNumber });
        this.removedRooms.delete(roomId);
        this.dirtyRooms.add(roomId);
        if (this.inResponse) this.heldRooms.add(roomId);
        this.scheduleWrite();
    }

    private scheduleWrite(): void {
        if (this.disposed || this.writeTimer !== undefined) return;
        this.writeTimer = setTimeout(() => {
            this.writeTimer = undefined;
            void this.flush().catch((error) => logger.warn("SlidingSyncCache: background write failed", error));
        }, WRITE_DELAY_MS);
    }

    /** Keep the history of the most recently active rooms only, so the cache stays small on big accounts. */
    private trimQuietRooms(): void {
        if (this.rooms.size <= ROOMS_WITH_HISTORY) return;
        const byActivity = [...this.rooms.values()].sort(
            (a, b) => (b.summary.bump_stamp ?? 0) - (a.summary.bump_stamp ?? 0),
        );
        for (const room of byActivity.slice(ROOMS_WITH_HISTORY)) {
            if (!this.context && room.counts) room.counts = trimSavedLedger(room.counts, QUIET_ROOM_COUNT_EVENTS);
            if (room.timeline.length <= 1) continue;
            room.timeline = room.timeline.slice(-1);
            room.prevBatch = null;
            if (this.context) {
                updateBoundary(room);
                this.markRoom(room.roomId);
            } else if (!this.dirtyRooms.has(room.roomId)) {
                this.dirtyRooms.add(room.roomId);
                this.scheduleWrite();
            }
        }
    }

    /**
     * Write pending changes in the calling task, as when the page is being closed: a write that starts later, after
     * another task has run, may never happen. Before the database is open, this is {@link flush}.
     */
    public flushNow(): void {
        if (this.context) {
            void this.flush().catch((error) => logger.warn("SlidingSyncCache: closing write failed", error));
            return;
        }
        if (this.writeTimer !== undefined) clearTimeout(this.writeTimer);
        this.writeTimer = undefined;
        const database = this.openDatabase;
        if (!database || this.disposed) {
            void this.flush();
            return;
        }
        // Write transactions on the same stores commit in the order they are created, so this lands after any write
        // already under way, which took the changes before these.
        const written = this.writePending(database);
        this.writing = this.writing.then(() => written);
    }

    private async write(): Promise<void> {
        if (this.disposed) return;
        if (!this.hasPendingWrites()) return;
        const database = await this.open();
        // Stopped while the database opened, such as by a logout deleting it.
        if (!database || this.disposed) return;
        await this.writePending(database);
    }

    /** Put the pending changes in a transaction straight away, and wait for it to finish. */
    private async writePending(database: IDBDatabase): Promise<void> {
        if (!this.hasPendingWrites()) return;
        const dirty = this.readyRooms();
        // After the ledgers are read, so those written are trimmed too. Rooms this trims are written next time.
        this.trimQuietRooms();
        const removed = [...this.removedRooms];
        const accountDataDirty = this.accountDataDirty;
        this.removedRooms.clear();
        this.accountDataDirty = false;
        try {
            const transaction = database.transaction([ROOMS, META], "readwrite");
            const rooms = transaction.objectStore(ROOMS);
            // An ordinary sync write cannot preserve a checkpoint from a previous session.
            transaction.objectStore(META).delete("resume");
            for (const roomId of dirty) {
                const room = this.rooms.get(roomId);
                if (room) rooms.put(room);
            }
            for (const roomId of removed) rooms.delete(roomId);
            if (accountDataDirty) transaction.objectStore(META).put([...this.accountData.values()], "accountData");
            // Nothing more is added, so it can commit now rather than at the end of the task.
            transaction.commit?.();
            await transactionDone(transaction);
        } catch (error) {
            // Writing again later would hit the same problem; the next session starts from the server instead.
            logger.warn("SlidingSyncCache: could not save rooms", error);
        }
    }

    private hasPendingWrites(): boolean {
        return this.dirtyRooms.size > 0 || this.removedRooms.size > 0 || this.accountDataDirty;
    }

    /**
     * The changed rooms that can be written now, each with its notification count ledger as last published. One
     * changed by a response still being applied, or whose counts are being worked out, waits: its last written
     * record stands until then.
     */
    private readyRooms(): string[] {
        const ready: string[] = [];
        let waiting = false;
        const unfinished: string[] = [];
        for (const roomId of this.dirtyRooms) {
            if (this.heldRooms.has(roomId)) continue;
            const saved = this.countsSource?.(roomId);
            if (saved === "pending") {
                waiting = true;
                continue;
            }
            if (saved === "unfinished") {
                unfinished.push(roomId);
                continue;
            }
            const room = this.rooms.get(roomId);
            // A room not counted yet, such as one still to be restored, keeps the ledger saved with it.
            if (room && saved) room.counts = saved;
            ready.push(roomId);
        }
        for (const roomId of [...ready, ...unfinished]) this.dirtyRooms.delete(roomId);
        if (waiting) this.scheduleWrite();
        return ready;
    }

    private open(): Promise<IDBDatabase | null> {
        // A stopped cache never opens, or reopens, the database: that would recreate deleted data.
        if (this.disposed) return Promise.resolve(null);
        // A cache created during a deletion opens once it has finished, so it never reads deleted data. Only the
        // open request itself is kept, so a later deletion stopping this cache never waits for itself.
        const deletion = this.deletionUnderWay;
        if (deletion) {
            return deletion.then(() => {
                this.deletionUnderWay = undefined;
                return this.open();
            });
        }
        this.database ??= new Promise<IDBDatabase | null>((resolve) => {
            if (typeof indexedDB === "undefined") {
                resolve(null);
                return;
            }
            let request: IDBOpenDBRequest;
            try {
                request = indexedDB.open(SlidingSyncCache.databaseName(this.userId, this.deviceId), SCHEMA_VERSION);
            } catch (error) {
                logger.warn("SlidingSyncCache: storage unavailable", error);
                resolve(null);
                return;
            }
            request.onupgradeneeded = (): void => {
                const database = request.result;
                // Schema 2 only adds optional fields and metadata. Keep the previous presentation cache.
                if (database.objectStoreNames.contains(ROOMS)) return;
                database.createObjectStore(ROOMS, { keyPath: "roomId" });
                database.createObjectStore(META);
            };
            request.onsuccess = (): void => {
                const database = request.result;
                // Another window is deleting the database (a logout) or replacing its schema: stop, without writing
                // anything more, so the data is not recreated.
                database.onversionchange = (): void => {
                    database.close();
                    this.openDatabase = undefined;
                    void this.invalidate();
                };
                this.openDatabase = database;
                resolve(database);
            };
            request.onerror = (): void => {
                logger.warn("SlidingSyncCache: storage unavailable", request.error);
                resolve(null);
            };
        });
        return this.database;
    }
}
