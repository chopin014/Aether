/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type ActivityPanelGame,
    type ActivityPanelViewModel as ActivityPanelViewModelInterface,
    type ActivityPanelViewSnapshot,
} from "@element-hq/web-shared-components";
import { logger } from "matrix-js-sdk/src/logger";
import type { DesktopActivitiesApi, DesktopActivitiesState, DesktopRunningGame } from "shared-types";

import { type ActivitySource, OWN_SETTINGS_CHANGED } from "../../activities/presence/ActivitySource";
import { isSharingPaused } from "../../activities/presence/ActivityPrivacy";
import { CallEvent, ElementCall } from "../../models/Call";
import { type CallStore, CallStoreEvent } from "../../stores/CallStore";
import { activityImageUrl } from "./activityPresentation";
import { openActivityPrivacySettings } from "./activityContext";

/** After a game closes the panel keeps showing it this long, like Discord. */
export const RECENT_GAME_MS = 5 * 60 * 1000;

interface Props {
    desktop: Pick<DesktopActivitiesApi, "getState" | "onState" | "prepareStream" | "cancelStream">;
    source: ActivitySource;
    callStore: Pick<CallStore, "connectedCalls"> & {
        on: (event: CallStoreEvent.ConnectedCalls, listener: () => void) => unknown;
        off: (event: CallStoreEvent.ConnectedCalls, listener: () => void) => unknown;
    };
    openPrivacy?: () => void;
    now?: () => number;
}

/**
 * Drives the activity panel over the account dock: the game running now (or for five minutes after it closed),
 * whether it is shared, and "Stream {game}", which preselects the game's window and starts the call's screen share.
 */
export class ActivityPanelViewModel
    extends BaseViewModel<ActivityPanelViewSnapshot, Props>
    implements ActivityPanelViewModelInterface
{
    private current?: { game: DesktopRunningGame };
    private recent?: { game: ActivityPanelGame; until: number };
    private recentTimer?: ReturnType<typeof setTimeout>;
    private call?: ElementCall;

    public constructor(props: Props) {
        super(props, { game: null, notSharing: false, stream: "hidden", busy: false });
        this.disposables.track(props.desktop.onState(this.onState));
        void props.desktop.getState().then((state) => state && !this.isDisposed && this.onState(state));
        this.disposables.track(
            props.source.subscribe((changed) => {
                if (changed.includes(OWN_SETTINGS_CHANGED)) this.refresh();
            }),
        );
        props.callStore.on(CallStoreEvent.ConnectedCalls, this.onCalls);
        this.disposables.track(() => props.callStore.off(CallStoreEvent.ConnectedCalls, this.onCalls));
        this.disposables.track(() => {
            this.call?.off(CallEvent.ScreenShare, this.refresh);
            clearTimeout(this.recentTimer);
        });
        this.onCalls();
    }

    private get now(): number {
        return (this.props.now ?? Date.now)();
    }

    private readonly onState = (state: DesktopActivitiesState): void => {
        // Removed games never reach here (the detector drops them); the oldest running game is the one shown.
        const games = [...state.games].sort((a, b) => a.startedAt - b.startedAt);
        const next = games[0];
        if (this.current && !games.some((g) => g.key === this.current!.game.key)) {
            // The game closed: keep showing it for a while, without a clock or a Stream button.
            this.recent = {
                game: { ...this.presentGame(this.current.game), running: false },
                until: this.now + RECENT_GAME_MS,
            };
            clearTimeout(this.recentTimer);
            this.recentTimer = setTimeout(() => {
                this.recent = undefined;
                this.refresh();
            }, RECENT_GAME_MS);
        }
        this.current = next ? { game: next } : undefined;
        if (next) this.recent = undefined;
        this.refresh();
    };

    private readonly onCalls = (): void => {
        const call = [...this.props.callStore.connectedCalls].find((c): c is ElementCall => c instanceof ElementCall);
        if (call === this.call) return;
        this.call?.off(CallEvent.ScreenShare, this.refresh);
        this.call = call;
        call?.on(CallEvent.ScreenShare, this.refresh);
        this.refresh();
    };

    private presentGame(game: DesktopRunningGame): ActivityPanelGame {
        const registered = this.props.source.getRegisteredGames().find((g) => g.id === game.key);
        const imageUrl = activityImageUrl(registered?.iconUrl);
        return {
            name: registered?.name ?? game.name,
            startedAt: game.startedAt,
            running: true,
            ...(imageUrl ? { imageUrl } : {}),
        };
    }

    private readonly refresh = (): void => {
        if (this.isDisposed) return;
        const live = this.current?.game;
        const game = live
            ? this.presentGame(live)
            : this.recent && this.recent.until > this.now
              ? this.recent.game
              : null;
        const privacy = this.props.source.getPrivacy();
        const gameShared = live
            ? this.props.source.getRegisteredGames().find((g) => g.id === live.key)?.sharing !== false
            : true;
        const notSharing =
            !privacy.sharing ||
            privacy.audience === "nobody" ||
            isSharingPaused(privacy, this.now) ||
            !gameShared ||
            !privacy.kinds.playing;
        const call = this.call;
        const stream = !live
            ? "hidden"
            : !call
              ? "join_voice"
              : !call.screenShare.available
                ? "hidden"
                : call.screenShare.sharing
                  ? "streaming"
                  : "available";
        this.snapshot.merge({ game, notSharing, stream });
    };

    public stream = (): void => {
        const live = this.current?.game;
        const call = this.call;
        if (!live || !call || this.snapshot.current.busy) return;
        this.snapshot.merge({ busy: true });
        void (async () => {
            try {
                // Where windows can be enumerated, the game's window answers the share request without a picker.
                await this.props.desktop.prepareStream(live.pid).catch(() => null);
                if (!call.screenShare.sharing) await call.toggleScreenShare();
            } catch (e) {
                logger.warn("Could not stream the game", e);
            } finally {
                // A share that did not start must not leave the game's window waiting for the next request.
                if (!call.screenShare.sharing) await this.props.desktop.cancelStream().catch(() => {});
                if (!this.isDisposed) this.snapshot.merge({ busy: false });
                this.refresh();
            }
        })();
    };

    public stopStream = (): void => {
        const call = this.call;
        if (!call?.screenShare.sharing) return;
        void call.toggleScreenShare().catch((e) => logger.warn("Could not stop streaming", e));
    };

    public openPrivacy = (): void => {
        (this.props.openPrivacy ?? openActivityPrivacySettings)();
    };
}
