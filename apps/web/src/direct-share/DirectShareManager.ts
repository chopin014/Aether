import {
    ClientEvent,
    decodeBase64,
    EventStatus,
    type IContent,
    JoinRule,
    KnownMembership,
    type MatrixClient,
    type MatrixEvent,
    MatrixEventEvent,
    RelationType,
    type Room,
    RoomEvent,
    SyncState,
    TypedEventEmitter,
} from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import { secureRandomString } from "matrix-js-sdk/src/randomstring";
import { type DirectShareApi, type DirectShareBundle } from "shared-types";

import {
    DIRECT_SHARE_CONTENT_KEY,
    DIRECT_SHARE_HAVE_EVENT_TYPE,
    DIRECT_SHARE_MSGTYPE,
    type DirectShareHaveContent,
    type DirectShareInfo,
    type DirectSharePreview,
    makeDirectShareContent,
    parseDirectShare,
} from "./content";
import { iceServersFor } from "./iceServers";
import { PeerLink } from "./PeerLink";
import { isPlayable } from "./playable";
import { decodeManifest, encodeManifest, type Manifest, manifestDigest, pieceSizeFor } from "./manifest";
import { type DirectShareSignal, type SignalSender, Signaling } from "./Signaling";
import { clearSteadyTimer, setSteadyInterval, type SteadyTimer } from "../utils/steadyTimers";
import {
    DownloadTask,
    ownerOf,
    ShareTask,
    type StoredTransfer,
    type Transfer,
    type TransferContext,
    type TransferStatus,
} from "./Transfer";
import SettingsStore from "../settings/SettingsStore";
import { CallStore, CallStoreEvent } from "../stores/CallStore";

const logger = rootLogger.getChild("DirectShare");

/** An offer older than this was sent while this device was offline; it is answered with "online" instead. */
const STALE_OFFER_MS = 45_000;
/** How many of the offers answered with "online" are remembered, for the ones that replace them. */
const MAX_ANSWERED_ONLINE = 256;
/** How often people looking at a transfer hear about it, at most. */
const UPDATE_INTERVAL_MS = 250;
/** How often the desktop host is asked to keep the computer awake while files move; each time lasts a minute. */
const KEEP_AWAKE_INTERVAL_MS = 20_000;
/**
 * Downloads still waiting for someone who has the files. A download is kept with its files once their list arrives;
 * until then it is only kept here, so that it still starts by itself after a restart.
 */
const WAITING_DOWNLOADS_KEY = "mx_direct_share_waiting_downloads";

/** A download kept in {@link WAITING_DOWNLOADS_KEY}. */
interface WaitingDownload {
    /** The {@link StoredTransfer.owner} it belongs to. */
    owner: string;
    roomId: string;
    eventId: string;
    sender: string;
    info: DirectShareInfo;
}

export enum DirectShareEvent {
    /** Something about a share changed; the argument is its id. */
    Update = "update",
    /** Someone in a call this device is in shared files in the call's room. */
    CallShare = "call_share",
}

type Handlers = {
    [DirectShareEvent.Update]: (shareId: string) => void;
    [DirectShareEvent.CallShare]: (event: MatrixEvent, info: DirectShareInfo) => void;
};

/** What a share's message card shows about it on this device. */
export interface DirectShareView {
    status: TransferStatus;
    /** Whether this device shares it (it was shared from here). */
    mine: boolean;
    /** Where a video that is shared from this device, or downloaded to it, plays from; also while it still comes. */
    mediaUrl?: string;
    /** The user IDs of everyone else who has it: the sharer, then those whose devices say so. */
    people: string[];
}

/**
 * Shares files directly between people's computers, without their homeserver: the files of a share stay on the
 * sharer's computer, and people who want them download them over direct WebRTC connections, from the sharer and from
 * each other. Matrix carries everything else: the share's message (with the hash that makes every byte checkable),
 * encrypted to-device messages to set up connections, and hidden events saying who has the files.
 *
 * Only on the desktop app, which can read and write files on disk.
 */
export class DirectShareManager extends TypedEventEmitter<DirectShareEvent, Handlers> {
    private static internalInstance: DirectShareManager | undefined;

    public static get instance(): DirectShareManager {
        return (DirectShareManager.internalInstance ??= new DirectShareManager());
    }

    /** Whether this app can share files directly. */
    public static get isSupported(): boolean {
        return !!window.electron?.directShare;
    }

    private client: MatrixClient | undefined;
    private signaling: Signaling | undefined;
    private readonly tasks = new Map<string, Transfer>();
    /** Who says they have each share, by the share message's event ID: user and device. */
    private readonly havers = new Map<string, Map<string, SignalSender & { eventId: string }>>();
    /** The shares whose havers were asked for because a card shows them: their IDs, by their message's event ID. */
    private readonly lookedUp = new Map<string, string>();
    /** Have events, by their own event ID, to forget them when redacted. */
    private readonly haveEvents = new Map<string, { shareEventId: string; key: string }>();
    private readonly pendingUpdates = new Set<string>();
    private updateTimer: ReturnType<typeof setTimeout> | undefined;
    private calm = false;
    /** The offers answered with "online", by who sent them and their session. */
    private readonly answeredOnline = new Set<string>();
    private keptAwakeAt = 0;
    private keepAwakeTimer: SteadyTimer | undefined;
    /** Stops hearing about the videos held up while they download. */
    private stopListening: (() => void) | undefined;
    private restored: Promise<void> = Promise.resolve();
    /** The share messages of the downloads in {@link WAITING_DOWNLOADS_KEY}. */
    private readonly waiting = new Set<string>();

    private get api(): DirectShareApi {
        return window.electron!.directShare!;
    }

    private readonly context: TransferContext = {
        api: undefined as unknown as DirectShareApi,
        self: { userId: "", deviceId: "" },
        newLink: async () => new PeerLink(await iceServersFor(this.client!)),
        sendSignal: (to, signal) => this.signaling?.send(to, signal) ?? Promise.resolve(false),
        calm: () => this.calm,
        changed: (transfer) => {
            // Saved with its files from now on.
            if (transfer.bundle && transfer.eventId && this.waiting.has(transfer.eventId)) {
                this.forgetWaiting(transfer.eventId);
            }
            this.queueUpdate(transfer.shareId);
        },
        announceHave: (transfer) => void this.announceHave(transfer),
    };

    /** Starts sharing and downloading for a signed-in client: picks up where the last run stopped. */
    public start(client: MatrixClient): void {
        if (!DirectShareManager.isSupported || this.client) return;
        this.client = client;
        this.context.api = this.api;
        this.context.self = { userId: client.getSafeUserId(), deviceId: client.getDeviceId() ?? "" };
        this.signaling = new Signaling(client, this.onSignal);
        client.on(RoomEvent.Timeline, this.onTimelineEvent);
        client.on(MatrixEventEvent.Decrypted, this.onDecrypted);
        client.on(RoomEvent.Redaction, this.onRedaction);
        CallStore.instance.on(CallStoreEvent.ConnectedCalls, this.onConnectedCalls);
        this.calm = CallStore.instance.connectedCalls.size > 0;
        this.stopListening = this.api.onWanted?.((bundleId, offsets) => {
            for (const task of this.tasks.values()) {
                if (task instanceof DownloadTask && task.bundle?.id === bundleId) task.want(offsets);
            }
        });
        this.restored = this.restore();
        // Not only when something about a transfer changes: a long upload can go minutes without that.
        this.keepAwakeTimer = setSteadyInterval(this.keepAwake, KEEP_AWAKE_INTERVAL_MS);
    }

    public stop(): void {
        if (!this.client) return;
        clearSteadyTimer(this.keepAwakeTimer);
        this.stopListening?.();
        this.stopListening = undefined;
        this.client.off(RoomEvent.Timeline, this.onTimelineEvent);
        this.client.off(MatrixEventEvent.Decrypted, this.onDecrypted);
        this.client.off(RoomEvent.Redaction, this.onRedaction);
        this.client.off(ClientEvent.Sync, this.onSync);
        CallStore.instance.off(CallStoreEvent.ConnectedCalls, this.onConnectedCalls);
        this.signaling?.dispose();
        this.signaling = undefined;
        for (const task of this.tasks.values()) task.dispose();
        this.tasks.clear();
        this.havers.clear();
        this.lookedUp.clear();
        this.haveEvents.clear();
        this.answeredOnline.clear();
        this.client = undefined;
    }

    /** Brings back the shares and downloads of the last run. */
    private async restore(): Promise<void> {
        let bundles: DirectShareBundle[];
        try {
            bundles = await this.api.list();
        } catch (error) {
            logger.warn("Could not list shared files", error);
            return;
        }
        for (const bundle of bundles) {
            let stored: StoredTransfer | undefined;
            try {
                stored = bundle.state ? (JSON.parse(bundle.state) as StoredTransfer) : undefined;
            } catch {
                stored = undefined;
            }
            // Another account's, or this account's from an earlier sign-in: theirs to pick up if they come back.
            if (stored?.owner && stored.owner !== ownerOf(this.context.self)) continue;
            // A share whose message was never sent, or a download that never got going: nothing to come back to.
            if (!stored || (stored.role === "share" && !stored.eventId)) {
                void this.api.remove(bundle.id).catch(() => {});
                continue;
            }
            try {
                if (stored.role === "share" && bundle.role === "share") {
                    const bytes = decodeBase64(stored.manifest);
                    const task = new ShareTask(
                        this.context,
                        stored.info,
                        stored.roomId,
                        stored.eventId,
                        bundle,
                        { manifest: decodeManifest(bytes), bytes },
                        stored.status,
                    );
                    this.tasks.set(task.shareId, task);
                } else if (stored.role === "download" && bundle.role === "download") {
                    const task = DownloadTask.restore(this.context, bundle, stored);
                    this.tasks.set(task.shareId, task);
                    if (stored.status === "downloading") task.start();
                }
            } catch (error) {
                logger.warn("Could not restore a transfer", error);
            }
        }
        for (const waiting of this.readWaiting()) {
            if (waiting.owner !== ownerOf(this.context.self)) continue;
            this.waiting.add(waiting.eventId);
            const info = parseDirectShare({ msgtype: DIRECT_SHARE_MSGTYPE, [DIRECT_SHARE_CONTENT_KEY]: waiting.info });
            if (!info || typeof waiting.roomId !== "string" || typeof waiting.sender !== "string") {
                this.forgetWaiting(waiting.eventId);
            } else if (this.tasks.has(info.id)) {
                // Its files' list arrived just before the restart.
                this.forgetWaiting(waiting.eventId);
            } else {
                this.startDownload(info, waiting.roomId, waiting.eventId, waiting.sender);
            }
        }
        // Who else has the files is only known once the rooms are.
        if (this.client?.isInitialSyncComplete()) this.onSync(SyncState.Prepared);
        else this.client?.on(ClientEvent.Sync, this.onSync);
        for (const shareId of this.tasks.keys()) this.queueUpdate(shareId);
    }

    private readonly onSync = (state: SyncState): void => {
        if (state !== SyncState.Prepared && state !== SyncState.Syncing) return;
        this.client?.off(ClientEvent.Sync, this.onSync);
        for (const task of this.tasks.values()) {
            if (task.eventId) void this.loadHavers(task.roomId, task.eventId);
            // A waiting download picked up before the rooms were known could not tell whether to help share yet.
            if (task instanceof DownloadTask && !task.bundle)
                task.help = this.helpsIn(this.client!.getRoom(task.roomId));
        }
    };

    private readonly onConnectedCalls = (calls: Set<unknown>): void => {
        const calm = calls.size > 0;
        if (calm === this.calm) return;
        this.calm = calm;
        for (const task of this.tasks.values()) task.onCalmChanged();
    };

    private queueUpdate(shareId: string): void {
        this.pendingUpdates.add(shareId);
        this.updateTimer ??= setTimeout(() => {
            this.updateTimer = undefined;
            const ids = [...this.pendingUpdates];
            this.pendingUpdates.clear();
            for (const id of ids) this.emit(DirectShareEvent.Update, id);
            this.keepAwake();
        }, UPDATE_INTERVAL_MS);
    }

    /** A computer nobody is using would otherwise fall asleep in the middle of a transfer, for both sides. */
    private readonly keepAwake = (): void => {
        const now = Date.now();
        if (!this.client || !this.busy || now - this.keptAwakeAt < KEEP_AWAKE_INTERVAL_MS / 2) return;
        this.keptAwakeAt = now;
        void this.api.keepAwake?.().catch((error) => logger.warn("Could not keep the computer awake", error));
    };

    /** What a share's card shows on this device. */
    public viewOf(info: DirectShareInfo, eventId: string | undefined, sender: string | undefined): DirectShareView {
        const task = this.tasks.get(info.id);
        const self = this.context.self;
        const mine = task instanceof ShareTask || (sender === self.userId && info.device_id === self.deviceId);
        const havers = eventId ? [...(this.havers.get(eventId)?.values() ?? [])] : [];
        const people = new Set(havers.map(({ userId }) => userId));
        // This person's other devices are not other people, except for one the files were shared from.
        people.delete(self.userId);
        return {
            status: task?.status ?? (mine ? { state: "stopped" } : { state: "idle" }),
            mine,
            mediaUrl: this.mediaUrlOf(task),
            people: [...new Set([...(sender && !mine ? [sender] : []), ...people])],
        };
    }

    /** Where a share's files are on this device, if they are. */
    public locationOf(shareId: string): string | undefined {
        return this.tasks.get(shareId)?.bundle?.location;
    }

    /** Waits for the transfers of the last run to be back, so a card does not briefly show the wrong state. */
    public get ready(): Promise<void> {
        return this.restored;
    }

    // ---- Sharing

    /** Files the user dropped or picked, on disk, for sharing; null for any that is not a file on disk. */
    public addFiles(files: File[]): Promise<Array<DirectShareBundle | null>> {
        return this.api.addFiles(files);
    }

    /** Which of these Files are folders the user dropped. */
    public classify(files: File[]): Promise<Array<"file" | "folder" | null>> {
        return this.api.classify(files);
    }

    public pickFolder(): Promise<DirectShareBundle | null> {
        return this.api.pickFolder();
    }

    /** Forgets files that were going to be shared, when the user changes their mind. */
    public discard(bundle: DirectShareBundle): void {
        void this.api.remove(bundle.id).catch(() => {});
    }

    /**
     * Shares files: checks them, then sends the message that offers them.
     * @param bundle - The files, from {@link addFiles} or {@link pickFolder}.
     * @param decorate - Adds the reply, thread and mentions to the message.
     * @param onProgress - How much of the files has been checked.
     * @param isCancelled - Whether the user cancelled while the files were being checked.
     * @param options - The file's type, and a send to wait for so that messages keep the order they were sent in.
     * @returns The message's event ID, or null if cancelled.
     */
    public async share(
        bundle: DirectShareBundle,
        roomId: string,
        threadId: string | null,
        decorate: (content: IContent) => void,
        onProgress: (done: number, total: number) => void,
        isCancelled: () => boolean,
        {
            mimetype,
            before,
            preview,
        }: { mimetype?: string; before?: Promise<unknown>; preview?: Promise<DirectSharePreview | undefined> } = {},
    ): Promise<string | null> {
        const client = this.client!;
        const pieceSize = pieceSizeFor(bundle.size);
        const stopProgress = this.api.onHashProgress((id, done) => {
            if (id === bundle.id) onProgress(done, bundle.size);
        });
        let hashes: Uint8Array;
        try {
            hashes = await this.api.hash(bundle.id, pieceSize);
        } catch (error) {
            void this.api.remove(bundle.id).catch(() => {});
            throw error;
        } finally {
            stopProgress();
        }
        // A failed earlier send does not hold this one back.
        await before?.catch(() => {});
        // Making the hint of a video can take longer than checking its bytes.
        const shown = bundle.kind === "file" ? await preview?.catch(() => undefined) : undefined;
        if (isCancelled()) {
            void this.api.remove(bundle.id).catch(() => {});
            return null;
        }
        onProgress(bundle.size, bundle.size);
        const manifest: Manifest = {
            name: bundle.name,
            kind: bundle.kind,
            pieceSize,
            files: bundle.files,
            size: bundle.size,
            hashes,
        };
        const bytes = encodeManifest(manifest);
        const info: DirectShareInfo = {
            v: 1,
            id: secureRandomString(24),
            name: bundle.name,
            kind: bundle.kind,
            size: bundle.size,
            files: bundle.files.length,
            manifest: await manifestDigest(bytes),
            device_id: client.getDeviceId()!,
            ...(bundle.kind === "file" && mimetype ? { mimetype } : {}),
            ...(shown ? { preview: shown } : {}),
        };
        // Ready before the message goes out: someone may ask for the files the moment they see it.
        const task = new ShareTask(this.context, info, roomId, undefined, bundle, { manifest, bytes });
        this.tasks.set(info.id, task);
        const content = makeDirectShareContent(info);
        decorate(content);
        try {
            const { event_id: eventId } = await client.sendMessage(roomId, threadId, content as never);
            task.setEventId(eventId);
            return eventId;
        } catch (error) {
            this.tasks.delete(info.id);
            task.dispose();
            void this.api.remove(bundle.id).catch(() => {});
            // Sending this message again would offer files that are no longer shared.
            const unsent = client
                .getRoom(roomId)
                ?.getPendingEvents()
                .find(
                    (event) =>
                        event.status === EventStatus.NOT_SENT &&
                        event.getContent()[DIRECT_SHARE_CONTENT_KEY]?.id === info.id,
                );
            if (unsent) client.cancelPendingEvent(unsent);
            throw error;
        }
    }

    /** Whether this app can play a share as it downloads. */
    public canPlay(info: DirectShareInfo): boolean {
        return DirectShareManager.isSupported && isPlayable(info) && !!this.api.mediaUrl && !!this.api.onWanted;
    }

    private mediaUrlOf(task: Transfer | undefined): string | undefined {
        const { bundle } = task ?? {};
        if (!bundle || !isPlayable(task!.info)) return undefined;
        const here =
            task instanceof DownloadTask ? task.isComplete || !!this.api.onWanted : task?.status.state === "sharing";
        return here ? this.api.mediaUrl?.(bundle.id) : undefined;
    }

    /** Stops sharing files shared from this device. */
    public stopSharing(shareId: string): void {
        const task = this.tasks.get(shareId);
        if (task instanceof ShareTask) {
            task.stop();
        } else if (task instanceof DownloadTask && task.isComplete) {
            // Keep the downloaded files, but stop sharing them.
            task.stopHelping();
            void this.redactHave(task);
        }
    }

    // ---- Downloading

    /** Whether this device helps share the files it downloads in a room. Never in public rooms: see the PR notes. */
    private helpsIn(room: Room | null): boolean {
        if (!room || room.getJoinRule() === JoinRule.Public) return false;
        return SettingsStore.getValue("directShare.helpShare");
    }

    /** Starts downloading a share, or resumes it. */
    public async download(event: MatrixEvent): Promise<void> {
        await this.restored;
        const info = parseDirectShare(event.getContent());
        const roomId = event.getRoomId();
        const eventId = event.getId();
        const sender = event.getSender();
        if (!info || !roomId || !eventId || !sender || !this.client) return;
        const existing = this.tasks.get(info.id);
        if (existing instanceof DownloadTask) {
            existing.start();
            return;
        }
        if (existing) return;
        const task = this.startDownload(info, roomId, eventId, sender);
        if (!task.bundle) this.keepWaiting(task);
    }

    private startDownload(info: DirectShareInfo, roomId: string, eventId: string, sender: string): DownloadTask {
        const task = new DownloadTask(
            this.context,
            info,
            roomId,
            eventId,
            sender,
            this.helpsIn(this.client?.getRoom(roomId) ?? null),
        );
        this.tasks.set(info.id, task);
        for (const haver of this.havers.get(eventId)?.values() ?? []) task.addHolder(haver);
        void this.loadHavers(roomId, eventId);
        task.start();
        this.queueUpdate(info.id);
        return task;
    }

    private readWaiting(): WaitingDownload[] {
        try {
            const list: unknown = JSON.parse(localStorage.getItem(WAITING_DOWNLOADS_KEY) ?? "[]");
            return Array.isArray(list) ? list.filter((item) => typeof item?.eventId === "string") : [];
        } catch {
            return [];
        }
    }

    private writeWaiting(list: WaitingDownload[]): void {
        try {
            if (list.length > 0) localStorage.setItem(WAITING_DOWNLOADS_KEY, JSON.stringify(list));
            else localStorage.removeItem(WAITING_DOWNLOADS_KEY);
        } catch (error) {
            logger.warn("Could not keep the waiting downloads", error);
        }
    }

    private keepWaiting(task: DownloadTask): void {
        if (!task.eventId) return;
        const list = this.readWaiting().filter((waiting) => waiting.eventId !== task.eventId);
        list.push({
            owner: ownerOf(this.context.self),
            roomId: task.roomId,
            eventId: task.eventId,
            sender: task.sender,
            info: task.info,
        });
        this.writeWaiting(list);
        this.waiting.add(task.eventId);
    }

    private forgetWaiting(eventId: string): void {
        this.waiting.delete(eventId);
        this.writeWaiting(this.readWaiting().filter((waiting) => waiting.eventId !== eventId));
    }

    public pause(shareId: string): void {
        const task = this.tasks.get(shareId);
        if (task instanceof DownloadTask) task.pause();
    }

    public resume(shareId: string): void {
        const task = this.tasks.get(shareId);
        if (task instanceof DownloadTask) task.start();
    }

    public retry(shareId: string): void {
        const task = this.tasks.get(shareId);
        if (task instanceof DownloadTask) task.retry();
    }

    /** Stops a download and deletes what was downloaded. */
    public cancel(shareId: string): void {
        const task = this.tasks.get(shareId);
        if (task instanceof DownloadTask && !task.isComplete) void this.forgetDownload(task);
    }

    /** Forgets a download. Unfinished files are deleted; finished ones stay where they are. */
    private async forgetDownload(task: DownloadTask): Promise<void> {
        this.tasks.delete(task.shareId);
        task.dispose();
        if (task.eventId && this.waiting.has(task.eventId)) this.forgetWaiting(task.eventId);
        if (task.bundle) await this.api.remove(task.bundle.id).catch(() => {});
        await this.redactHave(task);
        this.queueUpdate(task.shareId);
    }

    public async open(shareId: string): Promise<void> {
        const bundle = this.tasks.get(shareId)?.bundle;
        if (bundle) await this.api.open(bundle.id);
    }

    public async showInFolder(shareId: string): Promise<void> {
        const bundle = this.tasks.get(shareId)?.bundle;
        if (bundle) await this.api.showInFolder(bundle.id);
    }

    // ---- Who has the files

    private addHaver(shareEventId: string, haveEventId: string, sender: SignalSender): void {
        const key = `${sender.userId}|${sender.deviceId}`;
        let havers = this.havers.get(shareEventId);
        if (!havers) {
            havers = new Map();
            this.havers.set(shareEventId, havers);
        }
        havers.set(key, { ...sender, eventId: haveEventId });
        this.haveEvents.set(haveEventId, { shareEventId, key });
        const shown = this.lookedUp.get(shareEventId);
        if (shown) this.queueUpdate(shown);
        for (const task of this.tasks.values()) {
            if (task.eventId === shareEventId) {
                if (task instanceof DownloadTask) task.addHolder(sender);
                this.queueUpdate(task.shareId);
            }
        }
    }

    /** Reads a have event: someone's device has a share's files. */
    private readHave(event: MatrixEvent): void {
        if (event.getType() !== DIRECT_SHARE_HAVE_EVENT_TYPE || event.isRedacted()) return;
        const content = event.getContent<Partial<DirectShareHaveContent>>();
        const relation = event.getRelation();
        const sender = event.getSender();
        const eventId = event.getId();
        if (relation?.rel_type !== RelationType.Reference || !relation.event_id || !sender || !eventId) return;
        if (typeof content.device_id !== "string") return;
        this.addHaver(relation.event_id, eventId, { userId: sender, deviceId: content.device_id });
    }

    /** Finds out who has a share's files, for a card that shows them; once per share. */
    public async lookUpPeople(info: DirectShareInfo, roomId: string, eventId: string): Promise<void> {
        await this.restored;
        // One being downloaded or shared here has been looked up already.
        if (!this.client || this.lookedUp.has(eventId) || this.tasks.has(info.id)) return;
        this.lookedUp.set(eventId, info.id);
        await this.loadHavers(roomId, eventId);
        this.queueUpdate(info.id);
    }

    private async loadHavers(roomId: string, eventId: string): Promise<void> {
        try {
            const { events } = await this.client!.relations(roomId, eventId, RelationType.Reference);
            for (const event of events) this.readHave(event);
        } catch (error) {
            logger.info("Could not fetch who has the files", error);
        }
    }

    private readonly onTimelineEvent = (event: MatrixEvent, room: Room | undefined, toStart?: boolean): void => {
        this.readHave(event);
        if (!toStart && room) this.checkCallShare(event, room);
    };

    private readonly onDecrypted = (event: MatrixEvent): void => {
        this.readHave(event);
        const room = event.getRoomId() ? this.client?.getRoom(event.getRoomId()) : null;
        if (room) this.checkCallShare(event, room);
    };

    /** A share sent in the room of a call this device is in tells the call toast about it. */
    private checkCallShare(event: MatrixEvent, room: Room): void {
        const info = parseDirectShare(event.getContent());
        if (!info || event.getSender() === this.client?.getUserId()) return;
        // Only shares sent just now: not ones met again when scrolling back or after a restart.
        if (event.getLocalAge() > 60_000 || event.status !== null) return;
        if (!CallStore.instance.getActiveCall(room.roomId)) return;
        this.emit(DirectShareEvent.CallShare, event, info);
    }

    private readonly onRedaction = (redaction: MatrixEvent): void => {
        const redacted = redaction.event.redacts ?? redaction.getContent().redacts;
        if (typeof redacted !== "string") return;
        const have = this.haveEvents.get(redacted);
        if (have) {
            this.haveEvents.delete(redacted);
            const haver = this.havers.get(have.shareEventId)?.get(have.key);
            this.havers.get(have.shareEventId)?.delete(have.key);
            const shown = this.lookedUp.get(have.shareEventId);
            if (shown) this.queueUpdate(shown);
            for (const task of this.tasks.values()) {
                if (task.eventId === have.shareEventId) {
                    if (task instanceof DownloadTask && haver) task.removeHolder(haver);
                    this.queueUpdate(task.shareId);
                }
            }
        }
        // The share's message was removed: nobody shares or downloads it any more.
        for (const task of Array.from(this.tasks.values())) {
            if (task.eventId !== redacted) continue;
            if (task instanceof ShareTask) {
                task.stop();
                this.tasks.delete(task.shareId);
                if (task.bundle) void this.api.remove(task.bundle.id).catch(() => {});
            } else if (task instanceof DownloadTask) {
                void this.forgetDownload(task);
            }
            this.queueUpdate(task.shareId);
        }
    };

    /** Says in the room that this device has a share's files and helps share them. */
    private async announceHave(task: DownloadTask): Promise<void> {
        if (!task.eventId || !this.client) return;
        const content: DirectShareHaveContent = {
            "m.relates_to": { rel_type: "m.reference", event_id: task.eventId },
            "device_id": this.context.self.deviceId,
        };
        try {
            await this.client.sendEvent(task.roomId, DIRECT_SHARE_HAVE_EVENT_TYPE as never, content as never);
        } catch (error) {
            logger.warn("Could not say this device has the files", error);
        }
    }

    /** Takes back this device's have event for a share. */
    private async redactHave(task: DownloadTask): Promise<void> {
        if (!task.eventId || !this.client) return;
        const self = `${this.context.self.userId}|${this.context.self.deviceId}`;
        const mine = this.havers.get(task.eventId)?.get(self);
        if (!mine) return;
        try {
            await this.client.redactEvent(task.roomId, mine.eventId);
        } catch (error) {
            logger.warn("Could not take back the have event", error);
        }
    }

    // ---- Connections

    private readonly onSignal = (signal: DirectShareSignal, from: SignalSender): void => {
        void this.handleSignal(signal, from).catch((error) => logger.warn("Could not handle a signal", error));
    };

    private async handleSignal(signal: DirectShareSignal, from: SignalSender): Promise<void> {
        await this.restored;
        const task = this.tasks.get(signal.share);
        const client = this.client;
        if (!client) return;
        if (signal.kind !== "offer") {
            if (task instanceof DownloadTask && task.roomId === signal.room) await task.onSignal(from, signal);
            return;
        }
        if (!signal.sdp) return;
        // Only people in the room the files were shared in may download them.
        const room = client.getRoom(signal.room);
        if (room?.getMember(from.userId)?.membership !== KnownMembership.Join) return;
        if (!task || task.roomId !== signal.room) {
            // Not here (any more): say so, unless this device was never part of it.
            return;
        }
        const reply = { share: signal.share, room: signal.room, session: signal.session };
        // Whoever sent an offer that waited here while this device was offline has given up on it; they try again once
        // they hear this device is online. The clocks alone do not tell: an offer from a clock that is behind always
        // looks old, but one that replaces an offer answered with "online" has just been sent.
        const offerKey = (session: string): string => `${from.userId}|${from.deviceId}|${session}`;
        const fresh = signal.replaces !== undefined && this.answeredOnline.delete(offerKey(signal.replaces));
        if (!fresh && Date.now() - signal.ts > STALE_OFFER_MS) {
            this.answeredOnline.add(offerKey(signal.session));
            if (this.answeredOnline.size > MAX_ANSWERED_ONLINE) {
                this.answeredOnline.delete(this.answeredOnline.values().next().value!);
            }
            await this.signaling?.send(from, { ...reply, kind: "online" });
            return;
        }
        await task.acceptOffer(from, signal);
    }

    /** Whether anything is uploading or downloading now, which quitting would interrupt. */
    public get busy(): boolean {
        for (const task of this.tasks.values()) {
            const state = task.status.state;
            if (state === "downloading" || state === "checking") return true;
            if (task.status.state === "sharing" && task.status.to.length > 0) return true;
            if (task.status.state === "complete" && task.status.peers > 0) return true;
        }
        return false;
    }
}
