/*
Copyright 2024 New Vector Ltd.
Copyright 2019-2023 The Matrix.org Foundation C.I.C.
Copyright 2017, 2018 , 2019 New Vector Ltd
Copyright 2017 Vector Creations Ltd.
Copyright 2015, 2016 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import {
    ClientEvent,
    type IStartClientOpts,
    type MatrixClient,
    MemoryStore,
    PendingEventOrdering,
    SyncState,
} from "matrix-js-sdk/src/matrix";
import * as utils from "matrix-js-sdk/src/utils";
import { logger } from "matrix-js-sdk/src/logger";
import type { X509ClientInitOpts } from "@element-hq/element-web-module-api";

import SettingsStore from "./settings/SettingsStore";
import { RICH_PROFILE_SYNC_FIELDS } from "./profile/richProfile";
import MatrixActionCreators from "./actions/MatrixActionCreators";
import Modal from "./Modal";
import MatrixClientBackedSettingsHandler from "./settings/handlers/MatrixClientBackedSettingsHandler";
import * as StorageManager from "./utils/StorageManager";
import { AccessTokenRenewal } from "./utils/tokens/AccessTokenRenewal";
import { SlidingSyncManager } from "./SlidingSyncManager";
import { ResumeSession } from "./sliding-sync/ResumeSession";
import { MissingSavedRoomsError } from "./sliding-sync/MissingSavedRoomsError";
import { stopAfterFailedFence } from "./sliding-sync/stopAfterFailedFence";
import { _t, UserFriendlyError } from "./languageHandler";
import MatrixClientBackedController from "./settings/controllers/MatrixClientBackedController";
import ErrorDialog from "./components/views/dialogs/ErrorDialog";
import PlatformPeg from "./PlatformPeg";
import { isPresenceEnabled } from "./utils/presence";
import { readPresencePreference } from "./utils/presencePreference";
import SdkConfig from "./SdkConfig";
import { setDeviceIsolationMode } from "./settings/controllers/DeviceIsolationModeController.ts";
import { initialiseDehydrationIfEnabled } from "./utils/device/dehydration";
import { LegacyCryptoStoreError } from "./utils/LegacyCryptoStoreError.ts";
import { keepServerVersions, lastServerVersions } from "./utils/lastServerVersions";
import { markStartup } from "./performance/StartupTimings";
import { parseQsFromFragment } from "./vector/url_utils";

/** How a sliding sync loop started by the client ended. */
type SlidingSyncLoopOutcome = Parameters<NonNullable<IStartClientOpts["onSlidingSyncLoopEnded"]>>[0];

export interface MatrixClientPegAssignOpts {
    /**
     * If we are using Rust crypto, a key with which to encrypt the indexeddb.
     *
     * If provided, it must be exactly 32 bytes of data. If both this and
     * {@link MatrixClientPegAssignOpts.rustCryptoStorePassword} are undefined,
     * the store will be unencrypted.
     */
    rustCryptoStoreKey?: Uint8Array;

    /**
     * If we are using Rust crypto, a password which will be used to derive a key to encrypt the store with.
     *
     * An alternative to {@link MatrixClientPegAssignOpts.rustCryptoStoreKey}. Ignored if `rustCryptoStoreKey` is set.
     *
     * Deriving a key from a password is (deliberately) a slow operation, so prefer to pass a `rustCryptoStoreKey`
     * directly where possible.
     */
    rustCryptoStorePassword?: string;

    /**
     * Options for X.509 signing.
     */
    x509?: X509ClientInitOpts;
}

/**
 * Holds the current instance of the `MatrixClient` to use across the codebase.
 * Looking for an `MatrixClient`? Just look for the `MatrixClientPeg` on the peg
 * board. "Peg" is the literal meaning of something you hang something on. So
 * you'll find a `MatrixClient` hanging on the `MatrixClientPeg`.
 */
export interface IMatrixClientPeg {
    /**
     * The opts used to start the client
     */
    opts: IStartClientOpts;

    /**
     * Get the current MatrixClient, if any
     */
    get(): MatrixClient | null;

    /**
     * Get the current MatrixClient, throwing an error if there isn't one
     */
    safeGet(): MatrixClient;

    /**
     * Sets the current MatrixClient.
     * @param client The MatrixClient instance to set
     */
    set(client: MatrixClient): void;

    /**
     * Unset the current MatrixClient
     */
    unset(): void;

    /**
     * Prepare the MatrixClient for use, including initialising the store and crypto, but do not start it.
     */
    assign(opts?: MatrixClientPegAssignOpts): Promise<IStartClientOpts>;

    /**
     * Prepare the MatrixClient for use, including initialising the store and crypto, and start it.
     */
    start(opts?: MatrixClientPegAssignOpts): Promise<void>;

    /**
     * Whether cross-signing was ready on this device before its client started syncing, which this device can say
     * without the server. Once sync starts, the same question waits for the user's devices to be fetched again.
     * @returns False when it was not ready or could not be asked, so ask again before acting on that.
     */
    crossSigningReadyBeforeSync(): Promise<boolean>;

    /**
     * If we've registered a user ID we set this to the ID of the
     * user we've just registered. If they then go & log in, we
     * can send them to the welcome user (obviously this doesn't
     * guarantee they'll get a chat with the welcome user).
     *
     * @param {string} uid The user ID of the user we've just registered
     */
    setJustRegisteredUserId(uid: string | null): void;

    /**
     * Returns true if the current user has just been registered by this
     * client as determined by setJustRegisteredUserId()
     *
     * @returns {bool} True if user has just been registered
     */
    currentUserIsJustRegistered(): boolean;

    /**
     * If the current user has been registered by this device then this
     * returns a boolean of whether it was within the last N hours given.
     */
    userRegisteredWithinLastHours(hours: number): boolean;

    /**
     * If the current user has been registered by this device then this
     * returns a boolean of whether it was after a given timestamp.
     */
    userRegisteredAfter(date: Date): boolean;
}

/**
 * Wrapper object for handling the js-sdk Matrix Client object in the react-sdk
 * Handles the creation/initialisation of client objects.
 * This module provides a singleton instance of this class so the 'current'
 * Matrix Client object is available easily.
 */
class MatrixClientPegClass implements IMatrixClientPeg {
    // These are the default options used when when the
    // client is started in 'start'. These can be altered
    // at any time up to after the 'will_start_client'
    // event is finished processing.
    public opts: IStartClientOpts = {
        initialSyncLimit: 20,
    };

    private matrixClient: MatrixClient | null = null;
    private justRegisteredUserId: string | null = null;
    // The client whose Rust crypto last started with its IndexedDB store.
    private persistentCryptoClient?: MatrixClient;
    private crossSigningReady?: Promise<boolean>;

    public get(): MatrixClient | null {
        return this.matrixClient;
    }

    public safeGet(): MatrixClient {
        if (!this.matrixClient) {
            throw new UserFriendlyError("error_user_not_logged_in");
        }
        return this.matrixClient;
    }

    public set(client: MatrixClient): void {
        this.matrixClient = client;
        this.crossSigningReady = undefined;
    }

    public unset(): void {
        this.matrixClient = null;

        MatrixActionCreators.stop();
    }

    public async crossSigningReadyBeforeSync(): Promise<boolean> {
        return (await this.crossSigningReady) ?? false;
    }

    public setJustRegisteredUserId(uid: string | null): void {
        this.justRegisteredUserId = uid;
        if (uid) {
            const registrationTime = Date.now().toString();
            window.localStorage.setItem("mx_registration_time", registrationTime);
        }
    }

    public currentUserIsJustRegistered(): boolean {
        return !!this.matrixClient && this.matrixClient.credentials.userId === this.justRegisteredUserId;
    }

    public userRegisteredWithinLastHours(hours: number): boolean {
        if (hours <= 0) {
            return false;
        }

        try {
            const registrationTime = parseInt(window.localStorage.getItem("mx_registration_time")!, 10);
            const diff = Date.now() - registrationTime;
            return diff / 36e5 <= hours;
        } catch {
            return false;
        }
    }

    public userRegisteredAfter(timestamp: Date): boolean {
        try {
            const registrationTime = parseInt(window.localStorage.getItem("mx_registration_time")!, 10);
            return timestamp.getTime() <= registrationTime;
        } catch {
            return false;
        }
    }

    private onUnexpectedStoreClose = async (): Promise<void> => {
        if (!this.matrixClient) return;
        this.matrixClient.stopClient(); // stop the client as the database has failed
        void this.matrixClient.store.destroy();

        if (!this.matrixClient.isGuest()) {
            // If the user is not a guest then prompt them to reload rather than doing it for them
            // For guests this is likely to happen during e-mail verification as part of registration

            const brand = SdkConfig.get().brand;
            const platform = PlatformPeg.get()?.getHumanReadableName();

            // Determine the description based on the platform
            const description =
                platform === "Web Platform"
                    ? _t("error_database_closed_description|for_web", { brand })
                    : _t("error_database_closed_description|for_desktop");

            const [reload] = await Modal.createDialog(ErrorDialog, {
                title: _t("error_database_closed_title", { brand }),
                description,
                button: _t("action|reload"),
            }).finished;

            if (!reload) return;
        }

        PlatformPeg.get()?.reload();
    };

    /**
     * Implementation of {@link IMatrixClientPeg.assign}.
     */
    public assign(assignOpts: MatrixClientPegAssignOpts = {}): Promise<IStartClientOpts> {
        return ownedStartup(this.assignClient(assignOpts));
    }

    /** Throw if the client being started was stopped, or this window gave its session up, meanwhile. */
    private checkStillStarting(client: MatrixClient): void {
        if (this.matrixClient !== client || ResumeSession.instance.isReleased) {
            throw new Error("MatrixClientPeg: the client stopped while it was being started");
        }
    }

    private async assignClient(assignOpts: MatrixClientPegAssignOpts): Promise<IStartClientOpts> {
        if (!this.matrixClient) {
            throw new Error("createClient must be called first");
        }
        const startingClient = this.matrixClient;

        // An access token that has expired, or soon will, is renewed while the stores open. Requests made meanwhile,
        // such as for the push rules below, wait for it rather than fail with an unknown token first.
        AccessTokenRenewal.start(this.matrixClient);

        // Reading the rooms this device saved for sliding sync takes a while, and needs neither store nor crypto.
        if (SettingsStore.getValue("feature_simplified_sliding_sync")) {
            SlidingSyncManager.instance.prefetchSnapshot(this.matrixClient);
        }

        // The SDK needs server capabilities before starting sync. Fetch them while local stores
        // open; getVersions shares its cached request with later SDK feature checks. Where the server has answered
        // before, sync starts from that answer instead of waiting for this one, which is kept for the next start.
        const lastVersions = lastServerVersions(startingClient);
        void startingClient.getVersions().then(
            (versions) => keepServerVersions(startingClient, versions),
            (error: unknown) => logger.warn("Unable to prefetch server versions; startup will retry", error),
        );
        // Push rules must precede sync event processing, but can load alongside the local stores.
        // The SDK consumes this fresh result once; failures keep its normal startup retry path.
        const pushRulesReady = this.matrixClient.isGuest()
            ? undefined
            : this.matrixClient.getPushRules().catch((error: unknown) => {
                  logger.warn("Unable to prefetch push rules; sync startup will retry", error);
                  return undefined;
              });

        // Opening the sync store and starting crypto are independent, and each can take hundreds of milliseconds on a
        // big account, so they run side by side.
        const storeReady = this.startStore(this.matrixClient).then(() => markStartup("store_ready"));
        const cryptoReady = SettingsStore.getValue("lowBandwidth")
            ? undefined
            : this.initClientCrypto(assignOpts).then(() => markStartup("crypto_ready"));
        const [store, crypto] = await Promise.allSettled([storeReady, cryptoReady]);
        if (store.status === "rejected") throw store.reason;
        if (crypto.status === "rejected") throw crypto.reason;
        this.checkStillStarting(startingClient);

        const opts = utils.deepCopy(this.opts);
        // Both sync protocols await the rules only before processing events, so stored data and the first request
        // never wait on a slow push rules response.
        opts.initialPushRulesPromise = pushRulesReady;
        opts.lastServerVersions = lastVersions;
        // the react sdk doesn't work without this, so don't allow
        opts.pendingEventOrdering = PendingEventOrdering.Detached;
        opts.lazyLoadMembers = true;
        // Poll the user's `<server_name>/.well-known/matrix/client` for client config unless disabled by config.
        // Leaving `clientWellKnownPollPeriod` unset stops the SDK fetching it.
        if (SdkConfig.get("enable_client_well_known_lookups")) {
            opts.clientWellKnownPollPeriod = 2 * 60 * 60; // 2 hours
        }
        opts.threadSupport = true;
        if (SettingsStore.getValue("feature_user_status")) {
            opts.unstableMSC4429SyncUserProfileFields = ["org.matrix.msc4426.status", "org.matrix.msc4426.call"];
        }
        if (SettingsStore.getValue("feature_desktop_shell")) {
            // Where the server offers it, this is how profile changes arrive without asking for them.
            opts.unstableMSC4429SyncUserProfileFields = [
                ...(opts.unstableMSC4429SyncUserProfileFields ?? []),
                ...RICH_PROFILE_SYNC_FIELDS,
            ];
        }

        if (SettingsStore.getValue("feature_sliding_sync")) {
            throw new UserFriendlyError("sliding_sync_legacy_no_longer_supported");
        }

        // Sliding sync is used when it is turned on and the server offers it. A server that says it does not gets
        // regular sync instead, as sliding sync cannot work there. One that cannot be asked, such as while offline,
        // keeps sliding sync, so the rooms saved last time still show.
        const slidingSyncOn = SettingsStore.getValue("feature_simplified_sliding_sync");
        let serverOffersSlidingSync: boolean | undefined;
        if (slidingSyncOn && SlidingSyncManager.instance.isUnusable(this.matrixClient)) {
            // Offered, but it failed here lately: regular sync is used for a while before it is tried again.
            logger.warn("MatrixClientPeg: sliding sync failed on this server lately; using regular sync");
            serverOffersSlidingSync = false;
        } else if (slidingSyncOn) {
            serverOffersSlidingSync = await this.serverOffersSlidingSync(this.matrixClient);
        }
        if (slidingSyncOn && serverOffersSlidingSync === false) {
            logger.warn("MatrixClientPeg: the server offers no sliding sync; using regular sync");
        } else if (
            slidingSyncOn &&
            serverOffersSlidingSync === undefined &&
            !(await SlidingSyncManager.instance.hasPrefetchedSnapshot(this.matrixClient))
        ) {
            // Not known from here yet, and the server cannot be asked, such as on a first start while offline.
            // Sliding sync goes on where this device has rooms saved from it to show. Otherwise regular sync does,
            // which every server offers and which shows what it saved: a server without sliding sync must not leave
            // the app with no sync at all. The next start knows the answer.
            logger.warn(
                "MatrixClientPeg: the server could not be asked about sliding sync; using regular sync this time",
            );
            serverOffersSlidingSync = false;
        }
        const useSlidingSync = slidingSyncOn && serverOffersSlidingSync !== false;
        // Decided once, before any sync request: a start that does not resume fences what was saved to resume.
        const client = this.matrixClient;
        const plan = await ResumeSession.instance.plan(
            {
                enabled: !!SettingsStore.getValue("feature_sliding_sync_resume"),
                userId: client.getUserId(),
                deviceId: client.getDeviceId(),
                isGuest: client.isGuest(),
                serverOffersSlidingSync,
                unusable: SlidingSyncManager.instance.isUnusable(client),
                persistentCrypto: this.persistentCryptoClient === client,
                lowBandwidth: !!SettingsStore.getValue("lowBandwidth"),
                cacheStorage: typeof indexedDB !== "undefined",
            },
            useSlidingSync,
            () =>
                ResumeSession.instance.context(
                    client.baseUrl,
                    client.getSafeUserId(),
                    client.getDeviceId()!,
                    client.getCrypto(),
                    ResumeSession.shape(
                        { retention: SettingsStore.getValue("feature_retention") },
                        opts.unstableMSC4429SyncUserProfileFields,
                    ),
                ),
            SlidingSyncManager.instance.liveCache,
        );
        this.checkStillStarting(client);
        if (slidingSyncOn && !useSlidingSync) {
            // The saved rooms read early are not needed.
            SlidingSyncManager.instance.discardPrefetchedSnapshot();
        }
        if (useSlidingSync) {
            // A lost owner or cache cancels the resume: the start goes on as an ordinary one.
            const adoption =
                plan.kind === "resume"
                    ? await SlidingSyncManager.instance.adoptForResume(client, plan.context)
                    : undefined;
            this.checkStillStarting(client);
            opts.slidingSync = await SlidingSyncManager.instance.setup(
                this.matrixClient,
                this.getInitialRoomId(),
                this.getHomePrefetch(),
                adoption,
            );
            // Show the rooms this device saved last time while the first request is under way.
            opts.slidingSyncSnapshot = SlidingSyncManager.instance.snapshotLoader(this.matrixClient);
            // A resumed start continues from its checkpoint, committing each response before acknowledging it.
            opts.slidingSyncResume = SlidingSyncManager.instance.resumeFor(this.matrixClient);
            // Restored timelines whose saved history token was dropped find it again when paged back.
            opts.timelineHistoryRepair = SlidingSyncManager.instance.historyRepairFor(this.matrixClient);
            if (opts.slidingSyncResume) {
                opts.onSlidingSyncLoopEnded = (outcome): void =>
                    void this.recoverResumedSync(client, outcome).catch((error) =>
                        logger.error("MatrixClientPeg: could not recover from the resumed sliding sync ending", error),
                    );
            }
            // The saved rooms are applied in batches, each worked out once by what depends on every room.
            opts.slidingSyncSavedRoomsBatch = SlidingSyncManager.instance.holdForSavedRooms;
            this.fallBackWhenSlidingSyncFails(this.matrixClient);
        } else if (!slidingSyncOn) {
            void SlidingSyncManager.instance.checkSupport(this.matrixClient);
        }

        // Connect the matrix client to the dispatcher and setting handlers
        MatrixActionCreators.start(this.matrixClient);
        MatrixClientBackedSettingsHandler.matrixClient = this.matrixClient;
        MatrixClientBackedController.matrixClient = this.matrixClient;

        return opts;
    }

    /**
     * Whether the server offers sliding sync. The answer it gave last time decides at once, and is checked again in
     * the background; a server that has stopped offering it while sliding sync runs is moved to regular sync by
     * reloading. Without an answer from before, it waits for the server, as starting sync does anyway.
     */
    private async serverOffersSlidingSync(client: MatrixClient): Promise<boolean | undefined> {
        const manager = SlidingSyncManager.instance;
        const known = manager.knownServerSupport(client);
        const asking = manager.serverOffersSlidingSync(client);
        // Without rooms saved from sliding sync to show, the server's answer now decides: one that cannot be asked, such
        // as while offline, gets regular sync, which shows what it saved. Starting sync waits for the server anyway.
        if (known === undefined || !(await manager.hasPrefetchedSnapshot(client))) return asking;
        void asking.then((offers) => {
            if (offers !== false || !manager.isActiveFor(client)) return;
            // Reloading only helps once the next start will not read the old answer again, or it would reload
            // every time.
            if (manager.knownServerSupport(client) === true) {
                logger.warn("MatrixClientPeg: the server no longer offers sliding sync, but that could not be kept");
                return;
            }
            logger.warn("MatrixClientPeg: the server no longer offers sliding sync; reloading to use regular sync");
            // A fence that fails stops syncing and tells the user instead.
            void this.fenceResume(client).then(
                () => PlatformPeg.get()?.reload(),
                () => undefined,
            );
        });
        return known;
    }

    /**
     * Move to regular sync, by reloading, if sliding sync turns out to fail on the server though it is offered, such
     * as an endpoint that is not there. The next start then uses regular sync for a while, so it does not try again
     * at once; if that could not be kept, it stays rather than reload every time. Reloading hangs up on a call, so it
     * waits for any call to end.
     */
    private fallBackWhenSlidingSyncFails(client: MatrixClient): void {
        const manager = SlidingSyncManager.instance;
        const stop = manager.onUnusable(() => {
            stop();
            if (!manager.isActiveFor(client)) return;
            if (!manager.isUnusable(client)) {
                logger.warn("MatrixClientPeg: sliding sync fails on this server, but that could not be kept");
                return;
            }
            void this.reloadOnceNoCall(client).catch((error) =>
                logger.warn("MatrixClientPeg: could not move to regular sync", error),
            );
        });
    }

    /** Reload, to use regular sync, once no call is connected, if the client still syncs with sliding sync. */
    private async reloadOnceNoCall(client: MatrixClient): Promise<void> {
        await this.waitForNoCall("sliding sync fails on this server; using regular sync once the call ends");
        if (!SlidingSyncManager.instance.isActiveFor(client)) return;
        logger.warn("MatrixClientPeg: sliding sync fails on this server; reloading to use regular sync");
        await this.fenceResume(client);
        PlatformPeg.get()?.reload();
    }

    /**
     * Recover a resumed sliding sync connection that ended by itself. Whatever was saved to resume is fenced first,
     * so the next start syncs afresh. A rejected position, or a saved base missing rooms the user is in, reloads into
     * a fresh start, which has neither: the first time in a browser session it saves a new position as it goes, so the
     * start after it resumes; after that it saves none, so a server that keeps refusing cannot make the app reload
     * again. Any other failure reloads once per browser session, then shows the sync error instead. Reloading hangs up
     * on a call, so it waits for any call to end.
     */
    private async recoverResumedSync(client: MatrixClient, outcome: SlidingSyncLoopOutcome): Promise<void> {
        if (outcome.stopped) return;
        const userId = client.getUserId();
        const deviceId = client.getDeviceId();
        if (!userId || !deviceId) return;
        await this.fenceResume(client);
        if (outcome.rejected) {
            logger.warn("MatrixClientPeg: the saved sliding sync position was rejected; starting afresh");
            this.rebuildOnceOrBypass(userId, deviceId);
        } else if (outcome.error instanceof MissingSavedRoomsError) {
            logger.warn("MatrixClientPeg: the saved sliding sync rooms miss rooms the user is in; starting afresh");
            this.rebuildOnceOrBypass(userId, deviceId);
        } else if (ResumeSession.instance.takeRecoveryRetry(userId, deviceId)) {
            logger.warn("MatrixClientPeg: the resumed sliding sync failed; starting afresh", outcome.error);
        } else {
            logger.error("MatrixClientPeg: the resumed sliding sync failed again", outcome.error);
            const error = outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error));
            client.emit(ClientEvent.Sync, SyncState.Error, client.getSyncState(), { error });
            return;
        }
        await this.waitForNoCall("reloading to sync afresh once the call ends");
        if (!SlidingSyncManager.instance.isActiveFor(client)) return;
        PlatformPeg.get()?.reload();
    }

    /**
     * What the start after a refused saved base does. The fence already keeps it from using that base, so the first
     * one in a browser session builds a new one; a later one syncs without saving any.
     */
    private rebuildOnceOrBypass(userId: string, deviceId: string): void {
        const resume = ResumeSession.instance;
        if (!resume.takeRebuild(userId, deviceId)) resume.setFreshStartBypass(userId, deviceId);
    }

    /** Wait until no call is connected, logging the given reason if one is. */
    private async waitForNoCall(reason: string): Promise<void> {
        // Loaded here: the call stores depend on this module.
        const [{ CallStore, CallStoreEvent }, { SDKContextClass }, { LegacyCallHandlerEvent }] = await Promise.all([
            import("./stores/CallStore"),
            import("./contexts/SDKContextClass"),
            import("./LegacyCallHandler"),
        ]);
        const calls = CallStore.instance;
        const legacyCalls = SDKContextClass.instance.legacyCallHandler;
        const inCall = (): boolean => calls.connectedCalls.size > 0 || legacyCalls.getAllActiveCalls().length > 0;
        if (inCall()) {
            logger.warn(`MatrixClientPeg: ${reason}`);
            await new Promise<void>((resolve) => {
                const check = (): void => {
                    if (inCall()) return;
                    calls.off(CallStoreEvent.ConnectedCalls, check);
                    legacyCalls.off(LegacyCallHandlerEvent.CallsChanged, check);
                    legacyCalls.off(LegacyCallHandlerEvent.CallState, check);
                    resolve();
                };
                calls.on(CallStoreEvent.ConnectedCalls, check);
                legacyCalls.on(LegacyCallHandlerEvent.CallsChanged, check);
                legacyCalls.on(LegacyCallHandlerEvent.CallState, check);
            });
        }
    }

    /**
     * Fence the client's resume state before a reload that moves it to regular sync.
     * @throws if it could not be fenced. Syncing has then stopped and the user has been told: nothing may reload.
     */
    private async fenceResume(client: MatrixClient): Promise<void> {
        const userId = client.getUserId();
        const deviceId = client.getDeviceId();
        if (!userId || !deviceId) return;
        try {
            await ResumeSession.instance.invalidate(userId, deviceId, SlidingSyncManager.instance.liveCache);
        } catch (error) {
            await stopAfterFailedFence(client, error);
            throw error;
        }
    }

    /** Prioritize the destination before the UI can select a room from the first sync response. */
    private getInitialRoomId(): string | undefined {
        const route = parseQsFromFragment(window.location).location;
        const destination = route.match(/^\/room\/(![^/]+)(?:\/|$)/)?.[1];
        if (destination) return destination;
        // Explicit screens and aliases must keep their navigation intent. Only an empty route
        // restores the last room, matching MatrixChat.showScreenAfterLogin.
        if (route && route !== "/") return undefined;
        try {
            const lastRoom = localStorage.getItem("mx_last_room_id");
            return lastRoom?.startsWith("!") ? lastRoom : undefined;
        } catch {
            return undefined;
        }
    }

    /** Load the last Space and channel in the background without changing the Home destination. */
    private getHomePrefetch(): { roomId?: string; spaceId?: string } | undefined {
        if (parseQsFromFragment(window.location).location !== "/home") return undefined;
        try {
            const savedSpace = localStorage.getItem("mx_active_space");
            const spaceId = savedSpace?.startsWith("!") ? savedSpace : undefined;
            const savedRoom =
                (spaceId && localStorage.getItem(`mx_space_context_${spaceId}`)) ||
                localStorage.getItem("mx_last_room_id");
            const roomId = savedRoom?.startsWith("!") ? savedRoom : undefined;
            return roomId || spaceId ? { roomId, spaceId } : undefined;
        } catch {
            return undefined;
        }
    }

    /** Open the client's sync store, falling back to memory if IndexedDB is unusable. */
    private async startStore(client: MatrixClient): Promise<void> {
        for (const dbType of ["indexeddb", "memory"]) {
            try {
                const promise = client.store.startup();
                logger.log("MatrixClientPeg: waiting for MatrixClient store to initialise");
                await promise;
                break;
            } catch (err) {
                if (dbType === "indexeddb") {
                    logger.error("Error starting matrixclient store - falling back to memory store", err);
                    client.store = new MemoryStore({
                        localStorage: localStorage,
                    });
                } else {
                    logger.error("Failed to start memory store!", err);
                    throw err;
                }
            }
        }
        client.store.on?.("closed", this.onUnexpectedStoreClose);
    }

    /**
     * Attempt to initialize the crypto layer on a newly-created MatrixClient.
     */
    private async initClientCrypto(opts: MatrixClientPegAssignOpts): Promise<void> {
        if (!this.matrixClient) {
            throw new Error("createClient must be called first");
        }

        if (!opts.rustCryptoStoreKey && !opts.rustCryptoStorePassword) {
            logger.error("Warning! Not using an encryption key for rust crypto store.");
        }

        // Sessions which still hold a legacy (libolm) crypto store were never migrated to the rust
        // crypto stack, and we no longer have any way to migrate them. Bail out.
        if (await StorageManager.hasUnmigratedLegacyCryptoStore()) {
            throw new LegacyCryptoStoreError();
        }

        this.persistentCryptoClient = undefined;
        this.crossSigningReady = undefined;
        const client = this.matrixClient;
        await client.initRustCrypto({
            // Explicit: only a crypto store that outlives the page lets a sliding sync position be resumed.
            useIndexedDB: true,
            storageKey: opts.rustCryptoStoreKey,
            storagePassword: opts.rustCryptoStorePassword,
            caCertsPem: opts.x509?.userVerificationCaCertsPem,
            x509Signer: opts.x509?.signer,
            x509Validity: opts.x509?.validity,
        });
        // A window taking the session over waits for this, then opens the same crypto store: nothing goes on here.
        this.checkStillStarting(client);

        StorageManager.setCryptoInitialised(true);
        this.persistentCryptoClient = this.matrixClient;
        // Only a device that has to be verified asks this at start.
        if (SdkConfig.get("force_verification") && localStorage.getItem("force_verification_on_at_login")) {
            this.crossSigningReady = isCrossSigningReady(client);
        }

        setDeviceIsolationMode(this.matrixClient, SettingsStore.getValue("feature_exclude_insecure_devices"));

        // Start dehydration. This code is only for the case where the client
        // gets restarted, so we only do this if we already have the dehydration
        // key cached, and we don't have to try to rehydrate a device. If this
        // is a new login, we will start dehydration after Secret Storage is
        // unlocked.
        // It asks the server whether dehydration is supported, so it runs in the background rather than holding up
        // the first sync by a round trip.
        initialiseDehydrationIfEnabled(this.matrixClient, { onlyIfKeyCached: true, rehydrate: false }).catch((e) => {
            // We may get an error dehydrating, such as if cross-signing and
            // SSSS are not set up yet.  Just log the error and continue.
            // If SSSS gets set up later, we will re-try dehydration.
            logger.log("Error starting device dehydration", e);
        });
    }

    /**
     * Implementation of {@link IMatrixClientPeg.start}.
     */
    public start(assignOpts?: MatrixClientPegAssignOpts): Promise<void> {
        return ownedStartup(this.startSyncing(assignOpts));
    }

    private async startSyncing(assignOpts?: MatrixClientPegAssignOpts): Promise<void> {
        const opts = await this.assign(assignOpts);

        logger.log(`MatrixClientPeg: really starting MatrixClient`);
        markStartup("sync_starting");
        await this.matrixClient!.startClient(opts);
        // Apply persisted intent as soon as the SDK creates its sync API.
        if (
            !this.matrixClient!.isGuest() &&
            isPresenceEnabled(this.matrixClient!) &&
            !SettingsStore.getValue("lowBandwidth")
        ) {
            await this.matrixClient!.setSyncPresence(readPresencePreference(this.matrixClient!));
        }
        logger.log(`MatrixClientPeg: MatrixClient started`);
    }
}

/** Whether a client's cross-signing is ready; false when that cannot be told, such as while offline. */
async function isCrossSigningReady(client: MatrixClient): Promise<boolean> {
    try {
        return (await client.getCrypto()?.isCrossSigningReady()) ?? false;
    } catch (error) {
        logger.warn("Could not tell whether cross-signing was ready before syncing", error);
        return false;
    }
}

/**
 * Keep the resume owner lock until a start settles: a window taking the session over waits for it, crypto included,
 * before it opens the same stores.
 */
function ownedStartup<T>(starting: Promise<T>): Promise<T> {
    ResumeSession.instance.trackOwnedWork(starting);
    return starting;
}

/**
 * Note: You should be using a React context with access to a client rather than
 * using this, as in a multi-account world this will not exist!
 */
export const MatrixClientPeg: IMatrixClientPeg = new MatrixClientPegClass();

if (!window.mxMatrixClientPeg) {
    window.mxMatrixClientPeg = MatrixClientPeg;
}
