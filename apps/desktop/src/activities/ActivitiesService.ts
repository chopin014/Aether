/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type {
    DesktopActivitiesConfig,
    DesktopActivitiesState,
    DesktopGameSearchResult,
    DesktopMediaActivity,
    DesktopRichPresence,
} from "shared-types";

import { GameDetector, SCAN_INTERVAL_MS, type ProcessScanner } from "./GameDetector.js";
import type { GameIndex } from "./GameIndex.js";
import { InstallDirIdentifier } from "./InstallDirIdentifier.js";
import type { RichPresenceActivity } from "./RichPresenceServer.js";

/** What the service needs from the platform; injected so the loop can be tested without processes or sockets. */
export interface ActivitiesPlatform {
    platform: NodeJS.Platform;
    wayland: boolean;
    createScanner(): Promise<ProcessScanner>;
    loadIndex(): Promise<GameIndex | undefined>;
    /** Start the Rich Presence pipe; returns a stop function, or undefined when it could not start. */
    startRichPresence(
        onActivity: (connectionId: number, activity: RichPresenceActivity | null) => void,
    ): Promise<(() => Promise<void>) | undefined>;
    /** Read the playing music track, when the platform has a media watcher. */
    readMedia?: () => Promise<DesktopMediaActivity | null>;
}

const OFF: DesktopActivitiesConfig = {
    enabled: false,
    richPresence: false,
    media: false,
    overrides: { added: {}, renamed: {}, disabled: [] },
};

/**
 * Runs detection while the user has it on: scans every 5 seconds, serves the Rich Presence pipe, reads music, and
 * emits the combined state whenever it changes. Turning detection off stops all of it and clears the state.
 */
export class ActivitiesService {
    private config: DesktopActivitiesConfig = OFF;
    private index?: Promise<GameIndex | undefined>;
    private detector?: Promise<GameDetector>;
    private timer?: NodeJS.Timeout;
    private stopRichPresence?: () => Promise<void>;
    private readonly presence = new Map<number, RichPresenceActivity>();
    private media: DesktopMediaActivity | null = null;
    private lastEmitted = "";
    private ticking = false;

    public constructor(
        private readonly platform: ActivitiesPlatform,
        private readonly emit: (state: DesktopActivitiesState) => void,
        private readonly intervalMs = SCAN_INTERVAL_MS,
    ) {}

    public async configure(config: DesktopActivitiesConfig): Promise<void> {
        const previous = this.config;
        this.config = config;
        if (!config.enabled) {
            await this.stop();
            return;
        }
        if (config.richPresence && !this.stopRichPresence) {
            this.stopRichPresence = await this.platform.startRichPresence((id, activity) => {
                if (activity) this.presence.set(id, activity);
                else this.presence.delete(id);
                void this.publish();
            });
        } else if (!config.richPresence && this.stopRichPresence) {
            await this.stopRichPresence();
            this.stopRichPresence = undefined;
            this.presence.clear();
        }
        if (!config.media) this.media = null;
        const detector = await this.getDetector();
        if (JSON.stringify(previous.overrides) !== JSON.stringify(config.overrides))
            detector.setOverrides(config.overrides);
        if (!this.timer) {
            this.timer = setInterval(() => void this.tick(), this.intervalMs);
            this.timer.unref?.();
        }
        await this.tick();
    }

    public async search(query: string, limit: number): Promise<DesktopGameSearchResult[]> {
        const index = await this.getIndex();
        return (index?.search(query, limit) ?? []).map(({ id, name, popular, steamAppId }) => ({
            id,
            name,
            popular,
            ...(steamAppId ? { steamAppId } : {}),
        }));
    }

    public async stop(): Promise<void> {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        if (this.stopRichPresence) await this.stopRichPresence();
        this.stopRichPresence = undefined;
        this.presence.clear();
        this.media = null;
        this.detector = undefined;
        await this.publish();
    }

    /** One detection pass; skipped while the previous one is still running. */
    public async tick(): Promise<void> {
        if (this.ticking || !this.config.enabled) return;
        this.ticking = true;
        try {
            const detector = await this.getDetector();
            await detector.detect();
            if (this.config.media && this.platform.readMedia)
                this.media = await this.platform.readMedia().catch(() => null);
            await this.publish();
        } catch (e) {
            console.error("Game detection failed", e);
        } finally {
            this.ticking = false;
        }
    }

    private getIndex(): Promise<GameIndex | undefined> {
        this.index ??= this.platform.loadIndex().catch((e) => {
            console.warn("Game list unavailable; detection uses store files and launchers only", e);
            return undefined;
        });
        return this.index;
    }

    private getDetector(): Promise<GameDetector> {
        this.detector ??= (async () =>
            new GameDetector(
                await this.platform.createScanner(),
                await this.getIndex(),
                new InstallDirIdentifier(),
                this.config.overrides,
            ))();
        return this.detector;
    }

    private async publish(): Promise<void> {
        const state = await this.state();
        const fingerprint = JSON.stringify(state);
        if (fingerprint === this.lastEmitted) return;
        this.lastEmitted = fingerprint;
        this.emit(state);
    }

    private async state(): Promise<DesktopActivitiesState> {
        const enabled = this.config.enabled;
        const snapshot = enabled && this.detector ? (await this.detector).snapshot : { games: [], candidates: [] };
        const index = this.index ? await this.index : undefined;
        const richPresence: DesktopRichPresence[] = [];
        for (const [connectionId, activity] of this.presence) {
            // Tie the presence to the detected game running under the same process, which also names it when the
            // game did not send a name (Discord fills it from the developer portal; we fill it from detection). Only
            // by process: guessing would attach another app's presence to a game, or a hidden game's to nothing.
            const game = snapshot.games.find((g) => activity.pid !== undefined && g.pid === activity.pid);
            richPresence.push({
                connectionId,
                ...activity,
                ...(activity.name === undefined && game ? { name: game.name } : {}),
                ...(game ? { gameKey: game.key } : {}),
            });
        }
        return {
            games: snapshot.games,
            candidates: snapshot.candidates,
            richPresence,
            media: enabled ? this.media : null,
            environment: {
                platform: this.platform.platform,
                detection: enabled,
                wayland: this.platform.wayland,
                richPresence: this.stopRichPresence !== undefined,
                media: this.platform.readMedia !== undefined,
                knownGames: index?.size ?? 0,
            },
        };
    }
}
