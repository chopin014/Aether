import { logger } from "matrix-js-sdk/src/logger";
import {
    EventType,
    type IContent,
    type MatrixClient,
    MatrixEvent,
    type SyncUserProfile,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import {
    type MSC3575List,
    type MSC3575RoomData,
    type MSC3575SlidingSyncResponse,
    type SlidingSync,
    SlidingSyncEvent,
    type SlidingSyncResume,
    SlidingSyncState,
} from "matrix-js-sdk/src/sliding-sync";

import { type AnsweredLists, type CheckpointResponse, type ResumeContext, validLists } from "./ResumeCheckpoint";
import { type SlidingSyncCache } from "./SlidingSyncCache";
import { ResumeSession } from "./ResumeSession";
import { MissingSavedRoomsError } from "./MissingSavedRoomsError";

/** The ordinary lists a checkpoint saves. Search and any other list never count. */
const CHECKPOINT_LISTS = ["recent", "spaces", "invites", "favourites", "dms", "untagged"];
/**
 * How long joining the saved rooms' restores may go without any of them finishing before the resumed connection is
 * given up, such as when decrypting a room's saved events never ends. Generous: a slow device must not lose its resume.
 */
export const RESTORE_STALL_MS = 60_000;
/** The saved rooms joined at a time. The SDK applies this many without letting anything else run. */
const RESTORE_STEP = 8;
/** How long joining saved rooms runs before input and drawing are let in, in milliseconds. */
const RESTORE_SLICE_MS = 8;
/**
 * How long what is worked out from every room, such as each Space's rooms, waits while saved rooms are joined, in
 * milliseconds: it costs the same for one more room as for hundreds.
 */
const RESTORE_HOLD_MS = 250;

/** Let input and drawing in, then carry on ahead of other work where the browser can. */
async function yieldToInput(): Promise<void> {
    const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    if (typeof scheduler?.yield === "function") return scheduler.yield();
    return new Promise((resolve) => setTimeout(resolve, 0));
}

/** How long {@link letScreenCatchUp} waits at most, in milliseconds: a hidden window draws nothing. */
const DRAW_WAIT_MS = 100;

/**
 * Let what waits for a timer or for drawing run. {@link yieldToInput} comes back ahead of those, so a long run of
 * short steps would keep them waiting until its end.
 */
function letScreenCatchUp(): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, DRAW_WAIT_MS);
        globalThis.requestAnimationFrame?.(() =>
            setTimeout(() => {
                clearTimeout(timer);
                resolve();
            }, 0),
        );
    });
}

type ProfileUpdates = Record<string, { updated?: SyncUserProfile; removed?: string[] } | null>;
type StickyEvent = NonNullable<CheckpointResponse["stickyEvents"]>[number];

/** What the connection's owner does about the user's rooms, as each response is committed. */
export interface MembershipHandlers {
    /** Saved rooms the user is no longer in: they are shown as left and their rows dropped, within this response. */
    onGone(roomIds: string[]): void;
    /**
     * The server confirmed the rooms the user is in, and the rows kept agree with it. Told only once the response is
     * committed, while this window still owns resume and the connection still runs.
     */
    onReconciled(joined: ReadonlySet<string>): void;
    /**
     * Hold back what is worked out from every room while a batch of saved rooms is applied.
     * @returns What ends the hold.
     */
    holdRooms(): () => void;
}

/** What a response was asked and answered, gathered while it is applied and committed once it has been. */
interface PendingResponse {
    response: MSC3575SlidingSyncResponse;
    /** The cache's number for this response. */
    number: number;
    lists: AnsweredLists;
    /** Whether every ordinary list the request carried was answered with a count. */
    complete: boolean;
    /** Set when the response must not be acknowledged. */
    failure?: Error;
    /** The full profile projection after this response, when it changed any. */
    profiles?: Map<string, SyncUserProfile>;
    stickyEvents: StickyEvent[];
    /** The server's joined rooms, asked once the response's rooms are applied, or undefined when not asked. */
    joined?: Promise<ReadonlySet<string> | undefined>;
}

/**
 * Pair each ordinary list's ranges as sent with the count the server answered. Ranges planned for the next request
 * never count, nor does a list without an answered count.
 * @param sent - The lists the request carried, frozen as sent.
 * @param response - The server's answer.
 * @returns The answered lists, and whether every ordinary list was answered.
 */
export function answeredLists(
    sent: Readonly<Record<string, MSC3575List>> | undefined,
    response: MSC3575SlidingSyncResponse,
): { lists: AnsweredLists; complete: boolean } {
    const lists: AnsweredLists = {};
    let complete = !!sent;
    for (const name of CHECKPOINT_LISTS) {
        const ranges = sent?.[name]?.ranges;
        const count = response.lists?.[name]?.count;
        if (!Array.isArray(ranges) || !Number.isSafeInteger(count)) {
            complete = false;
            continue;
        }
        lists[name] = { ranges: ranges.map((range) => [...range]), count };
    }
    return { lists, complete };
}

/**
 * Merge a profiles extension response into a copy of the projection, as the SDK's profiles extension applies it to
 * the store: updated fields are set, removed fields become null and a user sent as null is dropped.
 * @returns The new projection, or undefined when nothing changed.
 */
export function mergeProfiles(
    current: ReadonlyMap<string, SyncUserProfile>,
    users: unknown,
): Map<string, SyncUserProfile> | undefined {
    if (typeof users !== "object" || users === null) return undefined;
    const entries = Object.entries(users as ProfileUpdates);
    if (entries.length === 0) return undefined;
    const merged = new Map(current);
    for (const [userId, update] of entries) {
        if (update === null) {
            merged.delete(userId);
            continue;
        }
        const profile: SyncUserProfile = { ...merged.get(userId) };
        if (typeof update?.updated === "object" && update.updated !== null) Object.assign(profile, update.updated);
        for (const field of Array.isArray(update?.removed) ? update.removed : []) {
            if (typeof field === "string") profile[field] = null;
        }
        merged.set(userId, profile);
    }
    return merged;
}

/** Whether a response may have changed which rooms the user is in. */
function membershipMayHaveChanged(response: MSC3575SlidingSyncResponse, userId: string): boolean {
    return Object.values(response.rooms ?? {}).some(
        (room: MSC3575RoomData) =>
            !!room.initial ||
            [...(room.timeline ?? []), ...(room.required_state ?? [])].some(
                (event) =>
                    event.type === EventType.RoomMember && (event as { state_key?: string }).state_key === userId,
            ),
    );
}

const countsOf = (lists: AnsweredLists): string =>
    JSON.stringify(CHECKPOINT_LISTS.map((name) => lists[name]?.count ?? null));

/** Whether an extension entry is an event with a type and object content, as the server sends them. */
function isRawEvent(event: unknown): event is { type: string; content: IContent } {
    if (typeof event !== "object" || event === null) return false;
    const { type, content } = event as { type?: unknown; content?: unknown };
    return typeof type === "string" && typeof content === "object" && content !== null;
}

/**
 * Feeds a checkpointing sliding sync connection's responses to its cache, and commits each once it is applied.
 *
 * Only what the server sent is saved: the rooms, and the account data, receipts, profiles and sticky events of the
 * extensions. Each response is committed exactly once, and a response that cannot be committed, such as one asked
 * with another request shape, is never acknowledged: the loop then ends.
 */
export class CheckpointResponses {
    private pending?: PendingResponse;
    private profiles: ReadonlyMap<string, SyncUserProfile>;
    // The last joined rooms answer, and the list counts it was asked at, while no response has made it stale.
    private joinedAnswer?: { joined: ReadonlySet<string>; counts: string };
    // Set until the first response of a resumed connection has joined every saved room's restore.
    private joinSavedRooms = false;
    // Whether the connection continues from a saved position, so the rows kept are a base the server builds on.
    private resumed = false;
    // Joined rooms with no row when the lists last covered the account on a resumed connection.
    private missingBase?: ReadonlySet<string>;
    private detached = false;
    // Resolved once the connection is let go, so nothing waits on its saved rooms any more.
    private readonly stopped = Promise.withResolvers<void>();
    private readonly detachListeners: () => void;

    /**
     * @param client - The client being synced.
     * @param slidingSync - Its checkpointing connection.
     * @param cache - The adopted cache, checkpointing with `context`.
     * @param context - The owner's frozen context.
     * @param generation - The owner generation the connection belongs to.
     * @param membership - What to do about the rooms the user left or is in.
     */
    public constructor(
        private readonly client: MatrixClient,
        private readonly slidingSync: SlidingSync,
        private readonly cache: SlidingSyncCache,
        private readonly context: ResumeContext,
        private readonly generation: number,
        private readonly membership: MembershipHandlers,
    ) {
        this.profiles = cache.restoredProfiles;
        slidingSync.on(SlidingSyncEvent.Lifecycle, this.onLifecycle);
        this.detachListeners = (): void => {
            slidingSync.off(SlidingSyncEvent.Lifecycle, this.onLifecycle);
        };
    }

    /** Stop listening to the connection. */
    public detach(): void {
        this.detached = true;
        this.detachListeners();
        this.pending = undefined;
        this.stopped.resolve();
    }

    /** Whether the connection still runs with this commit path: stopping it drops every lifecycle listener. */
    private get isCurrent(): boolean {
        return !this.detached && this.slidingSync.listeners(SlidingSyncEvent.Lifecycle).includes(this.onLifecycle);
    }

    /**
     * The starting point to give the SDK: the saved position if there is one, otherwise a new connection that earns
     * its first checkpoint.
     * @param pos - The validated saved position.
     */
    public resume(pos: string | undefined): SlidingSyncResume {
        // A resumed position builds on the saved rows: the first response may leave out rooms still restoring.
        this.joinSavedRooms = pos !== undefined;
        this.resumed = pos !== undefined;
        this.missingBase = undefined;
        return { pos, connId: this.context.conn_id, shape: this.context.shape, checkpoint: this.checkpoint };
    }

    private readonly onLifecycle = (
        state: SlidingSyncState,
        response: MSC3575SlidingSyncResponse | null,
        error?: Error,
    ): void => {
        if (!response || error) return;
        if (state === SlidingSyncState.RequestFinished) this.begin(response);
        else if (state === SlidingSyncState.Complete && this.pending?.response === response) this.stage(this.pending);
    };

    /** A response arrived: hold the cache's writes for it and note what it answered. */
    private begin(response: MSC3575SlidingSyncResponse): void {
        const sent = this.slidingSync.getRequestForResponse(response);
        const { lists, complete } = answeredLists(sent?.lists, response);
        const pending: PendingResponse = { response, number: 0, lists, complete, stickyEvents: [] };
        try {
            pending.number = this.cache.beginResponse();
        } catch (error) {
            pending.failure = error instanceof Error ? error : new Error(String(error));
        }
        // A response to a request of another shape cannot be saved under this connection's context.
        if (sent?.shape !== this.context.shape) pending.failure ??= new Error("Sliding sync request shape changed");
        this.pending = pending;
    }

    /**
     * The response's rooms are applied: save what its extensions sent, from the response itself so that nothing
     * restored or made up locally is saved as the server's.
     */
    private stage(pending: PendingResponse): void {
        const extensions = pending.response.extensions ?? {};
        try {
            const accountData = extensions["account_data"] as
                | { global?: unknown[]; rooms?: Record<string, unknown[]> }
                | undefined;
            for (const event of accountData?.global ?? []) {
                if (isRawEvent(event)) this.cache.observeAccountData(new MatrixEvent(event));
            }
            for (const [roomId, events] of Object.entries(accountData?.rooms ?? {})) {
                for (const event of Array.isArray(events) ? events : []) {
                    if (isRawEvent(event)) this.cache.observeRoomAccountData(roomId, new MatrixEvent(event));
                }
            }
            const receipts = extensions["receipts"] as { rooms?: Record<string, unknown> } | undefined;
            for (const [roomId, event] of Object.entries(receipts?.rooms ?? {})) {
                if (isRawEvent(event)) this.cache.observeReceipt(roomId, new MatrixEvent(event));
            }
            const profiles = extensions["org.matrix.msc4262.profiles"] as { users?: unknown } | undefined;
            pending.profiles = mergeProfiles(this.profiles, profiles?.users);
            const sticky = extensions["org.matrix.msc4354.sticky_events"] as
                | { rooms?: Record<string, { events?: unknown }> }
                | undefined;
            for (const room of Object.values(sticky?.rooms ?? {})) {
                if (Array.isArray(room?.events)) pending.stickyEvents.push(...(room.events as StickyEvent[]));
            }
        } catch (error) {
            pending.failure ??= error instanceof Error ? error : new Error(String(error));
        }
        // Membership is checked where the answered lists cover the account, or are growing towards it from a
        // committed base. The answer is started now, while the response's extensions are processed.
        if (pending.complete && validLists(pending.lists, !this.cache.checkpoint)) {
            pending.joined = this.joinedRooms(pending);
        }
    }

    /** The server's joined rooms, asked again only when a response may have changed them. */
    private joinedRooms(pending: PendingResponse): Promise<ReadonlySet<string> | undefined> {
        const counts = countsOf(pending.lists);
        const known = this.joinedAnswer;
        const userId = this.client.getSafeUserId();
        if (known && known.counts === counts && !membershipMayHaveChanged(pending.response, userId)) {
            return Promise.resolve(known.joined);
        }
        this.joinedAnswer = undefined;
        return this.client.getJoinedRooms().then(
            ({ joined_rooms: joined }) => {
                const answer = new Set(joined);
                if (this.pending === pending) this.joinedAnswer = { joined: answer, counts };
                return answer;
            },
            (error: unknown) => {
                logger.warn("SlidingSync: could not check which rooms the user is in", error);
                return undefined;
            },
        );
    }

    /**
     * Join every saved room's restore, a few rooms at a time so that progress shows.
     * @throws if a restore fails, if the connection is let go meanwhile, or if no room finishes restoring for
     *     {@link RESTORE_STALL_MS}. The response is then not acknowledged and the loop ends.
     */
    private async joinRestores(roomIds: string[]): Promise<void> {
        const stopped = this.stopped.promise.then(() => "stopped" as const);
        // What the response brought, such as who is in a call, shows before the rooms it says nothing about.
        await letScreenCatchUp();
        let endHold = this.membership.holdRooms();
        let heldSince = performance.now();
        let sliceStart = heldSince;
        try {
            for (let i = 0; i < roomIds.length; i += RESTORE_STEP) {
                // A long list of rooms must not keep the page from answering.
                if (performance.now() - sliceStart >= RESTORE_SLICE_MS) {
                    await yieldToInput();
                    if (performance.now() - heldSince >= RESTORE_HOLD_MS) {
                        endHold();
                        endHold = this.membership.holdRooms();
                        // What the hold kept back has just run, and shows before more rooms are joined.
                        await letScreenCatchUp();
                        heldSince = performance.now();
                    }
                    sliceStart = performance.now();
                }
                await this.joinBatch(roomIds.slice(i, i + RESTORE_STEP), stopped);
            }
        } finally {
            endHold();
        }
    }

    /** Join the restores of a few saved rooms, which the SDK applies one after another as one batch for the app. */
    private async joinBatch(batch: string[], stopped: Promise<"stopped">): Promise<void> {
        const restoring = this.slidingSync.restoreSavedRooms(batch);
        // Ownership is kept while the restore works on crypto, even past a stall. A connection let go for a
        // takeover is followed by the client stopping, which closes crypto, before ownership is released.
        ResumeSession.instance.trackOwnedWork(Promise.race([restoring, stopped]));
        // Each room is joined on its own, so the stall time counts from the last room that finished rather than
        // from the start of the batch. Joining a room the batch is applying waits for that same work.
        for (const roomId of batch) {
            await this.untilRestored(this.slidingSync.restoreSavedRooms([roomId]), stopped);
        }
        await this.untilRestored(restoring, stopped);
    }

    /**
     * Wait for a restore to finish.
     * @throws if it fails, if the connection is let go first, or if it takes longer than {@link RESTORE_STALL_MS}.
     */
    private async untilRestored(restoring: Promise<void>, stopped: Promise<"stopped">): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stalled = new Promise<"stalled">((resolve) => {
            timer = setTimeout(() => resolve("stalled"), RESTORE_STALL_MS);
        });
        try {
            const outcome = await Promise.race([restoring.then(() => "restored" as const), stalled, stopped]);
            if (outcome === "stopped") {
                throw new Error("Sliding sync connection stopped while saved rooms were restored");
            }
            if (outcome === "stalled") {
                throw new Error(`Saved rooms made no restore progress for ${RESTORE_STALL_MS} ms`);
            }
        } finally {
            clearTimeout(timer);
        }
    }

    /**
     * Commit an applied response. The SDK awaits this before it acknowledges the response's position; a rejection
     * ends the loop without acknowledging it.
     */
    public readonly checkpoint = async (response: MSC3575SlidingSyncResponse): Promise<void> => {
        const pending = this.pending;
        if (!pending || pending.response !== response) throw new Error("Sliding sync response was not begun");
        if (pending.failure) throw pending.failure;
        const session = ResumeSession.instance;
        const owned = (): boolean => session.isOwner && session.isCurrent(this.generation);
        if (!owned()) throw new Error("Sliding sync resume ownership lost");
        // Resolves to the rooms the response confirmed, if it did, to publish once the commit holds.
        const commit = (async (): Promise<ReadonlySet<string> | undefined> => {
            if (this.joinSavedRooms) {
                // The resumed position is acknowledged only once every saved room it builds on is in place: one the
                // response leaves out may still be restoring in the background, and its failure must keep the
                // position unacknowledged. Restores under way are joined; a failed one rejects here.
                this.joinSavedRooms = false;
                await this.joinRestores([...this.cache.restoredRoomIds]);
                if (!this.isCurrent) throw new Error("Sliding sync connection stopped while saved rooms were restored");
                if (!owned()) throw new Error("Sliding sync resume ownership lost");
            }
            const joined = await pending.joined;
            const reconciled = !!joined && this.reconcile(pending, joined);
            await this.cache.commitResponse(pending.number, {
                pos: response.pos,
                lists: pending.lists,
                reconciled,
                profiles: pending.profiles,
                stickyEvents: pending.stickyEvents,
            });
            return reconciled ? joined : undefined;
        })();
        // A window taking over waits for the commit before it can read or write the cache.
        session.trackOwnedWork(commit);
        let confirmed: ReadonlySet<string> | undefined;
        try {
            confirmed = await commit;
        } finally {
            if (this.pending === pending) this.pending = undefined;
        }
        if (pending.profiles) this.profiles = pending.profiles;
        if (!owned()) throw new Error("Sliding sync resume ownership lost");
        // Saved rooms are shown as live only once the response confirming them is saved, by the connection that
        // still runs here.
        if (confirmed && this.isCurrent) this.membership.onReconciled(confirmed);
    };

    /**
     * Bring the rows kept in line with the rooms the server says the user is in, within this response: a saved room
     * the user is no longer in is dropped. An invite is the server's to report.
     * @returns Whether membership is verified for the answered lists: every row is a joined room and, once the lists
     *     cover the account, every joined room has its row. While the lists grow, a joined room may wait beyond
     *     them: membership is only checked then on top of a base already committed.
     * @throws {@link MissingSavedRoomsError} when a resumed connection's lists cover the account but a joined room has
     *     had no row at two checks in a row. The server sends only what changed, so it may never send that room.
     */
    private reconcile(pending: PendingResponse, joined: ReadonlySet<string>): boolean {
        const gone = [...this.cache.roomIds].filter(
            (roomId) =>
                !joined.has(roomId) && this.client.getRoom(roomId)?.getMyMembership() !== KnownMembership.Invite,
        );
        if (gone.length > 0) this.membership.onGone(gone);
        const kept = this.cache.roomIds;
        if ([...kept].some((roomId) => !joined.has(roomId))) return false;
        const missing = validLists(pending.lists, true) ? [...joined].filter((roomId) => !kept.has(roomId)) : [];
        const missingBefore = this.missingBase;
        this.missingBase = this.resumed && missing.length > 0 ? new Set(missing) : undefined;
        // A room joined just before the server was asked may be missing once, until the next response sends it.
        // Missing again, the server considers it unchanged since the saved position, and never sends it.
        if (missingBefore && missing.some((roomId) => missingBefore.has(roomId))) {
            throw new MissingSavedRoomsError(missing.filter((roomId) => missingBefore.has(roomId)));
        }
        return missing.length === 0;
    }
}
