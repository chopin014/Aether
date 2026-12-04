/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { IconButton, Text } from "@vector-im/compound-web";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { ScreenShareIcon } from "../../desktop/LiveIcons";
import { ActivityArt, useActivityNow } from "../ActivityCard/ActivityCard";
import { formatActivityClock } from "../ActivityCard/activityTime";
import styles from "./ActivityPanelView.module.css";

/** The game shown in the panel. */
export interface ActivityPanelGame {
    name: string;
    /** The game's icon (an HTTP URL already resolved from mxc), when known. */
    imageUrl?: string;
    startedAt: number;
    /** False for a few minutes after the game closed, while the panel still shows it. */
    running: boolean;
}

/**
 * What the Stream button can do: start streaming the game, stop the current stream, explain that a voice channel is
 * needed first, or nothing (no voice channel can be streamed into here).
 */
export type ActivityPanelStream = "available" | "streaming" | "join_voice" | "hidden";

export interface ActivityPanelViewSnapshot {
    /** Nothing is shown while no game runs or recently ran. */
    game: ActivityPanelGame | null;
    /** The game is not shown to anyone: sharing off, paused, Invisible, or turned off for this game. */
    notSharing: boolean;
    stream: ActivityPanelStream;
    /** A stream is starting; the button waits. */
    busy: boolean;
    /** Freeze the clock (tests and stories). */
    now?: number;
}

export interface ActivityPanelViewActions {
    /** Stream the game into the connected voice channel, choosing its window directly where possible. */
    stream: () => void;
    stopStream: () => void;
    /** Open activity privacy, where sharing can be turned on. */
    openPrivacy: () => void;
}

export type ActivityPanelViewModel = ViewModel<ActivityPanelViewSnapshot, ActivityPanelViewActions>;

/**
 * The bar over the account dock while a game runs, like Discord's activity panel: the game, how long it has been
 * running (or that it is not shared), and a one-click "Stream {game}" into the voice channel.
 */
export function ActivityPanelView({ vm }: { vm: ActivityPanelViewModel }): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { game, notSharing, stream, busy, now: frozen } = useViewModel(vm);
    const now = useActivityNow(!!game?.running, frozen);
    if (!game) return null;

    let status: JSX.Element;
    if (notSharing) {
        status = (
            <button type="button" className={styles.notSharing} onClick={vm.openPrivacy}>
                {_t("activities|panel|not_sharing")}
            </button>
        );
    } else if (game.running) {
        status = (
            <Text as="span" size="xs" className={styles.status}>
                {stream === "streaming"
                    ? _t("activities|panel|streaming_for", { time: formatActivityClock(now - game.startedAt) })
                    : _t("activities|panel|playing_for", { time: formatActivityClock(now - game.startedAt) })}
            </Text>
        );
    } else {
        status = (
            <Text as="span" size="xs" className={styles.status}>
                {_t("activities|panel|just_played")}
            </Text>
        );
    }

    const streamTooltip =
        stream === "streaming"
            ? _t("activities|panel|stop_streaming")
            : stream === "join_voice"
              ? _t("activities|panel|join_voice_to_stream", { game: game.name })
              : _t("activities|panel|stream_game", { game: game.name });

    return (
        <section className={styles.panel} aria-label={_t("activities|panel|label", { game: game.name })}>
            <span className={styles.art}>
                <ActivityArt activity={{ kind: "playing", name: game.name, imageUrl: game.imageUrl }} size="sm" />
                {stream === "streaming" && <span className={styles.live}>{_t("activities|panel|live")}</span>}
            </span>
            <span className={styles.text}>
                <Text as="span" size="sm" weight="semibold" className={styles.name}>
                    {game.name}
                </Text>
                {status}
            </span>
            {game.running && stream !== "hidden" && (
                <IconButton
                    tooltip={streamTooltip}
                    aria-pressed={stream === "streaming"}
                    disabled={busy || stream === "join_voice"}
                    onClick={stream === "streaming" ? vm.stopStream : vm.stream}
                >
                    <ScreenShareIcon />
                </IconButton>
            )}
        </section>
    );
}
