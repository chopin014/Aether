/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ClientEvent, type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import type { DesktopActivitiesApi, DesktopActivitiesConfig, DesktopActivitiesState } from "shared-types";

import { ActivityHistory, historyKey } from "./local/ActivityHistory";
import { composeLocalActivities, type GameSetting, isFromGame } from "./local/composeLocalActivities";
import { type ActivitySource, OWN_SETTINGS_CHANGED, type RegisteredGameChange } from "./presence/ActivitySource";
import {
    activitiesForViewer,
    type ActivityPrivacy,
    DEFAULT_ACTIVITY_PRIVACY,
    isKindShared,
    isSharingPaused,
} from "./presence/ActivityPrivacy";
import { type ActivityEnvironment, type GameCandidate, type RegisteredGame } from "./presence/RegisteredGame";
import { ActivityKind, type GamePlatform, type RecentActivityEntry, type UserActivity } from "./presence/UserActivity";
import { type StreamableGame } from "./streaming/StreamableGame";
import { ActivityTransport } from "./transport/ActivityTransport";
import { selectActivityRecipients } from "./transport/activityRecipients";

const logger = rootLogger.getChild("MatrixActivitySource");

/** Account data holding the person's activity choices, synced between their devices. Aether's own type. */
export const ACTIVITY_SETTINGS_TYPE = "io.aether.activity_settings" as const;

/** Per-game choices kept in account data. */
export interface StoredGame extends GameSetting {
    name?: string;
    removed?: boolean;
}

/** Content of {@link ACTIVITY_SETTINGS_TYPE}. */
export interface ActivitySettingsContent {
    privacy?: Partial<ActivityPrivacy>;
    games?: Record<string, StoredGame>;
    /** Programs added by hand: candidate key (a hash of the path) → name. */
    added?: Record<string, string>;
}

/** Games seen on this device: kept locally only, like Discord's own registered-games list. */
interface SeenGame {
    name: string;
    platform: GamePlatform;
    exePath?: string;
    lastPlayedAt: number;
}

/** Waits before saving activity settings again after a failure; the last one repeats. */
const SAVE_RETRY_MS = [5_000, 15_000, 60_000];

interface Options {
    client: MatrixClient;
    /** The desktop host's detection; absent on the web, where only other people's activity is shown. */
    desktop?: DesktopActivitiesApi;
    storage?: Pick<Storage, "getItem" | "setItem">;
    /** Whether activity goes only to devices their owner has signed (the "exclude insecure devices" setting). */
    onlySignedDevices?: () => boolean;
    now?: () => number;
}

function readJson<T>(storage: Options["storage"], key: string, fallback: T): T {
    try {
        const raw = storage?.getItem(key);
        return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
        return fallback;
    }
}

/**
 * The real activity source: detection from the desktop host, the person's settings in account data, history on this
 * device, and other people's activity over encrypted to-device events. Nothing is detected or sent until
 * {@link start} is called (the activities feature is on).
 */
export class MatrixActivitySource implements ActivitySource {
    public readonly transport: ActivityTransport;
    private readonly listeners = new Set<(changed: string[]) => void>();
    private readonly history: ActivityHistory;
    private desktopState: DesktopActivitiesState | null = null;
    private local: UserActivity[] = [];
    private localFingerprint = "";
    private settings: ActivitySettingsContent = {};
    /** The newest choices still to be written to account data. */
    private unsaved?: ActivitySettingsContent;
    private saving?: Promise<void>;
    private saveFailed = false;
    private saveRetry?: ReturnType<typeof setTimeout>;
    private saveAttempt = 0;
    private seen: Record<string, SeenGame>;
    private icons: Record<string, string>;
    private readonly iconRequests = new Set<string>();
    private unsubscribeDesktop?: () => void;
    private minuteTimer?: ReturnType<typeof setInterval>;
    private started = false;
    private readonly now: () => number;

    public constructor(private readonly opts: Options) {
        this.now = opts.now ?? Date.now;
        const userId = opts.client.getUserId() ?? "";
        this.history = new ActivityHistory(opts.storage, `mx_activity_history:${userId}`);
        this.seen = readJson(opts.storage, `mx_activity_seen_games:${userId}`, {});
        this.icons = readJson(opts.storage, `mx_activity_icons:${userId}`, {});
        this.transport = new ActivityTransport({
            client: opts.client,
            getPrivacy: () => this.getPrivacy(),
            getLocal: () => this.local,
            getRecent: () => this.ownRecent(),
            onRemoteChange: (userId) => this.emit([userId]),
            onlySignedDevices: opts.onlySignedDevices,
            now: this.now,
        });
        this.readSettings();
    }

    public get client(): MatrixClient {
        return this.opts.client;
    }

    public start(): void {
        if (this.started) return;
        this.started = true;
        this.opts.client.on(ClientEvent.AccountData, this.onAccountData);
        if (this.opts.desktop) {
            this.unsubscribeDesktop = this.opts.desktop.onState((state) => this.onDesktopState(state));
            void this.opts.desktop.getState().then((state) => state && this.onDesktopState(state));
            void this.configureDesktop();
        }
        // Extends the current session in history and drops expired activities from the active list.
        this.minuteTimer = setInterval(() => this.recompose(), 60_000);
        this.transport.start();
        // Choices that could not be saved before a restart of the feature are tried again.
        this.writeSettings();
    }

    public async stop(): Promise<void> {
        if (!this.started) return;
        this.started = false;
        this.opts.client.off(ClientEvent.AccountData, this.onAccountData);
        this.unsubscribeDesktop?.();
        clearInterval(this.minuteTimer);
        clearTimeout(this.saveRetry);
        // The transport stops sending at once; its last (empty) update goes out while detection is turned off.
        const transportStopped = this.transport.stop();
        await this.opts.desktop?.configure({ ...this.desktopConfig(), enabled: false });
        await transportStopped;
        this.desktopState = null;
        this.local = [];
        this.emit([this.ownUserId]);
    }

    private get ownUserId(): string {
        return this.opts.client.getUserId() ?? "";
    }

    // ActivitySource

    public getActivities(userId: string): UserActivity[] {
        return userId === this.ownUserId ? this.local : this.transport.getActivities(userId);
    }

    public getRecent(userId: string): RecentActivityEntry[] | undefined {
        if (userId === this.ownUserId) return this.ownRecent();
        return this.transport.getRecent(userId);
    }

    public getActiveUserIds(): string[] {
        const ids = this.transport.getActiveUserIds();
        return this.local.length ? [this.ownUserId, ...ids] : ids;
    }

    /**
     * The game someone could ask to see streamed: the oldest running game whose "Playing" activity they may see under
     * the privacy choices, with its process. Undefined when they may see none. With `gameKey`, only that game.
     */
    public streamableGameFor(userId: string, gameKey?: string): StreamableGame | undefined {
        const privacy = this.getPrivacy();
        const recipient = selectActivityRecipients(this.opts.client, privacy).find((r) => r.userId === userId);
        if (!recipient) return undefined;
        const visible = activitiesForViewer(privacy, recipient.viewer, this.local, this.now()).filter(
            (activity) => activity.kind === ActivityKind.Playing,
        );
        const games = [...(this.desktopState?.games ?? [])].sort((a, b) => a.startedAt - b.startedAt);
        for (const game of games) {
            if (gameKey !== undefined && game.key !== gameKey) continue;
            const activity = visible.find((a) => isFromGame(a, game.key));
            if (activity) return { key: game.key, name: activity.name, pid: game.pid };
        }
        return undefined;
    }

    public getPrivacy(): ActivityPrivacy {
        const saved = this.settings.privacy ?? {};
        return { ...DEFAULT_ACTIVITY_PRIVACY, ...saved, kinds: { ...DEFAULT_ACTIVITY_PRIVACY.kinds, ...saved.kinds } };
    }

    public setPrivacy(change: Partial<ActivityPrivacy>): void {
        this.saveSettings({ ...this.settings, privacy: { ...this.settings.privacy, ...change } });
    }

    public getRegisteredGames(): RegisteredGame[] {
        const games = this.settings.games ?? {};
        const running = new Map((this.desktopState?.games ?? []).map((g) => [g.key, g]));
        const keys = new Set([...Object.keys(this.seen), ...running.keys(), ...Object.keys(this.settings.added ?? {})]);
        const list: RegisteredGame[] = [];
        for (const key of keys) {
            if (games[key]?.removed) continue;
            const live = running.get(key);
            const seen = this.seen[key];
            const added = this.settings.added?.[key];
            const detectedName = live?.name ?? seen?.name ?? added ?? key;
            list.push({
                id: key,
                name: games[key]?.name ?? detectedName,
                detectedName,
                platform: live?.platform ?? seen?.platform ?? "other",
                ...(this.icons[key] ? { iconUrl: this.icons[key] } : {}),
                ...((live?.exePath ?? seen?.exePath) ? { exePath: live?.exePath ?? seen?.exePath } : {}),
                sharing: games[key]?.sharing !== false,
                hideFromHistory: games[key]?.hideFromHistory === true,
                addedByUser: added !== undefined,
                ...((live ? this.now() : seen?.lastPlayedAt)
                    ? { lastPlayedAt: live ? this.now() : seen?.lastPlayedAt }
                    : {}),
                playing: live !== undefined,
            });
        }
        return list.sort(
            (a, b) => Number(b.playing) - Number(a.playing) || (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0),
        );
    }

    public updateGame(id: string, change: RegisteredGameChange): void {
        const games = { ...this.settings.games, [id]: { ...this.settings.games?.[id], ...change } };
        this.saveSettings({ ...this.settings, games });
    }

    public removeGame(id: string): void {
        const games = { ...this.settings.games, [id]: { ...this.settings.games?.[id], removed: true } };
        const added = { ...this.settings.added };
        delete added[id];
        delete this.seen[id];
        this.writeLocal("seen_games", this.seen);
        this.saveSettings({ ...this.settings, games, added });
    }

    public getCandidates(): GameCandidate[] {
        return (this.desktopState?.candidates ?? []).map((c) => ({
            pid: c.pid,
            key: c.key,
            name: c.name,
            exePath: c.exePath,
            platform: c.platform,
        }));
    }

    public addCandidate(pid: number, name?: string): void {
        const candidate = this.desktopState?.candidates.find((c) => c.pid === pid);
        if (!candidate) return;
        const key = candidate.key;
        const games = { ...this.settings.games };
        if (games[key]?.removed) games[key] = { ...games[key], removed: false };
        this.saveSettings({
            ...this.settings,
            games,
            added: { ...this.settings.added, [key]: name?.trim() || candidate.name },
        });
    }

    public removeRecent(entryId?: string): void {
        this.history.remove(entryId);
        this.transport.update();
        this.emit([this.ownUserId]);
    }

    public reportDetection(gameId: string): void {
        logger.info(`Detection reported as wrong for ${gameId}`);
    }

    public environment(): ActivityEnvironment {
        const env = this.desktopState?.environment;
        return {
            detection: !!this.opts.desktop && (env?.detection ?? false),
            wayland: env?.wayland ?? false,
            richPresence: env?.richPresence ?? false,
        };
    }

    public subscribe(listener: (changed: string[]) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    // Internals

    private ownRecent(): RecentActivityEntry[] {
        if (!this.getPrivacy().keepHistory) return [];
        return this.history.entries(this.now(), new Set(this.local.map(historyKey)));
    }

    private desktopConfig(): DesktopActivitiesConfig {
        const privacy = this.getPrivacy();
        const games = this.settings.games ?? {};
        return {
            // The main switch also stops detection: nothing is scanned when someone does not share at all.
            enabled: this.started && privacy.sharing,
            richPresence: privacy.kinds.playing,
            media: privacy.kinds.listening,
            overrides: {
                added: this.settings.added ?? {},
                renamed: Object.fromEntries(
                    Object.entries(games)
                        .filter(([, g]) => g.name)
                        .map(([k, g]) => [k, g.name!]),
                ),
                disabled: Object.entries(games)
                    .filter(([, g]) => g.removed)
                    .map(([k]) => k),
            },
        };
    }

    private async configureDesktop(): Promise<void> {
        await this.opts.desktop
            ?.configure(this.desktopConfig())
            .catch((e) => logger.warn("Could not configure detection", e));
    }

    private onDesktopState(state: DesktopActivitiesState): void {
        if (!this.started) return;
        this.desktopState = state;
        const now = this.now();
        let seenChanged = false;
        for (const game of state.games) {
            const before = this.seen[game.key];
            this.seen[game.key] = {
                name: game.name,
                platform: game.platform,
                exePath: game.exePath,
                lastPlayedAt: now,
            };
            if (!before || before.name !== game.name) seenChanged = true;
            void this.ensureIcon(
                game.key,
                game.exePath,
                game.store?.distributor === "steam" ? game.store.id : undefined,
            );
        }
        // Saved on changes only, not on every scan; lastPlayedAt is refreshed with the next change or history tick.
        if (seenChanged) this.writeLocal("seen_games", this.seen);
        this.recompose();
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    /** Upload the game's icon once to the person's own homeserver, so viewers never contact a store or Discord. */
    private async ensureIcon(key: string, exePath: string, steamAppId: string | undefined): Promise<void> {
        if (this.icons[key] || this.iconRequests.has(key) || !this.opts.desktop) return;
        this.iconRequests.add(key);
        try {
            const dataUrl = await this.opts.desktop.gameIcon({ exePath, steamAppId });
            if (!dataUrl) return;
            const blob = await (await fetch(dataUrl)).blob();
            const { content_uri: mxc } = await this.opts.client.uploadContent(blob, {
                type: blob.type || "image/png",
                name: "game-icon.png",
            });
            this.icons[key] = mxc;
            this.writeLocal("icons", this.icons);
            this.recompose();
        } catch (e) {
            logger.warn(`Could not prepare the icon for ${key}`, e);
        }
    }

    /** Rebuild the person's activities; send and notify when they changed. */
    private recompose(): void {
        const now = this.now();
        const local = composeLocalActivities(this.desktopState, this.settings.games ?? {}, this.icons, now);
        // Games hidden from history are still shared live; they are just never recorded. Activity ids carry the
        // detector's game key (`detected:<key>:…`, `rich-presence:<key>:…`).
        const hidden = Object.entries(this.settings.games ?? {})
            .filter(([, g]) => g.hideFromHistory)
            .map(([k]) => k);
        // Only what is shared right now is recorded: activity from while sharing was off or paused, or of a kind that
        // is not shared, must not appear in the recent list once sharing is back.
        const privacy = this.getPrivacy();
        const recording = privacy.keepHistory && privacy.sharing && !isSharingPaused(privacy, now);
        const recordable = recording
            ? local.filter(
                  (a) =>
                      isKindShared(privacy, a.kind) &&
                      !hidden.some((k) => a.id.startsWith(`detected:${k}:`) || a.id.startsWith(`rich-presence:${k}:`)),
              )
            : [];
        const historyChanged = this.history.observe(recordable, now);
        const fingerprint = JSON.stringify(local.map(({ updatedAt: _u, expiresAt: _e, ...rest }) => rest));
        this.local = local;
        if (fingerprint !== this.localFingerprint || historyChanged) {
            this.localFingerprint = fingerprint;
            this.transport.update();
            this.emit([this.ownUserId]);
        }
    }

    private readonly onAccountData = (event: MatrixEvent): void => {
        if (event.getType() !== ACTIVITY_SETTINGS_TYPE) return;
        // While this device's choices are still being written, the server's copy is older: an echo of an earlier
        // write must not undo a newer choice (such as turning sharing back on after it was just turned off).
        if (this.unsaved || this.saving) return;
        this.readSettings();
        this.applySettings();
    };

    private readSettings(): void {
        const content = this.opts.client.getAccountData(ACTIVITY_SETTINGS_TYPE)?.getContent<ActivitySettingsContent>();
        this.settings = content && typeof content === "object" ? content : {};
    }

    /**
     * Apply new choices at once and write them to account data. Writes go one at a time, newest last, so a slow
     * earlier write can never land after a newer one; changes made while one is in flight are merged into the next.
     * A failed write is retried with a growing delay until it succeeds or newer choices replace it.
     */
    private saveSettings(settings: ActivitySettingsContent): void {
        this.settings = settings;
        this.unsaved = settings;
        clearTimeout(this.saveRetry);
        this.saveAttempt = 0;
        this.writeSettings();
        this.applySettings();
    }

    private writeSettings(): void {
        if (this.saving || !this.unsaved) return;
        this.saving = (async () => {
            while (this.unsaved) {
                const content = this.unsaved;
                try {
                    await this.opts.client.setAccountData(ACTIVITY_SETTINGS_TYPE, content);
                } catch (e) {
                    logger.warn("Could not save activity settings", e);
                    this.setSaveFailed(true);
                    const delay = SAVE_RETRY_MS[Math.min(this.saveAttempt++, SAVE_RETRY_MS.length - 1)];
                    this.saveRetry = setTimeout(() => this.writeSettings(), delay);
                    return;
                }
                if (this.unsaved === content) this.unsaved = undefined;
            }
            this.saveAttempt = 0;
            this.setSaveFailed(false);
        })().finally(() => (this.saving = undefined));
    }

    private setSaveFailed(failed: boolean): void {
        if (this.saveFailed === failed) return;
        this.saveFailed = failed;
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    public settingsSaveFailed(): boolean {
        return this.saveFailed;
    }

    /** Make the current choices take effect: detection, own activity, what friends receive and the screens. */
    private applySettings(): void {
        void this.configureDesktop();
        this.recompose();
        this.transport.update();
        this.emit([OWN_SETTINGS_CHANGED]);
    }

    private writeLocal(name: string, value: unknown): void {
        try {
            this.opts.storage?.setItem(`mx_activity_${name}:${this.ownUserId}`, JSON.stringify(value));
        } catch {
            // Storage can be unavailable (private windows); the data then lasts for this session only.
        }
    }

    private emit(changed: string[]): void {
        for (const listener of this.listeners) listener(changed);
    }
}
