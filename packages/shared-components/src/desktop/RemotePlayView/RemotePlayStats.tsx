import React, { type JSX, useEffect } from "react";

import { useI18n } from "../../core/i18n/i18nContext";
import type { RemotePlayDirect, RemotePlayGuestState, RemotePlayViewModel } from "./RemotePlayView";
import styles from "./RemotePlayGame.module.css";

type Playing = Extract<RemotePlayGuestState, { kind: "playing" }>;
type Translate = ReturnType<typeof useI18n>["translate"];

/** Whether a key press is the shortcut that shows or hides the connection details: Ctrl+Alt+S. */
export function isStatsShortcut(event: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "metaKey">): boolean {
    return event.code === "KeyS" && event.ctrlKey && event.altKey && !event.metaKey;
}

/**
 * Shows or hides the connection details on Ctrl+Alt+S, even while the game has the keyboard: the shortcut is taken
 * before the game sees it.
 */
export function useStatsShortcut(vm: RemotePlayViewModel, target: Window | null): void {
    useEffect(() => {
        if (!target) return;
        const onKey = (event: KeyboardEvent): void => {
            if (!isStatsShortcut(event)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.type === "keydown" && !event.repeat) vm.toggleStatsOverlay();
        };
        // Capturing, so this runs before the layer that sends keys to the game.
        target.addEventListener("keydown", onKey, true);
        target.addEventListener("keyup", onKey, true);
        return () => {
            target.removeEventListener("keydown", onKey, true);
            target.removeEventListener("keyup", onKey, true);
        };
    }, [vm, target]);
}

/** How the game gets here: straight, through a relay, or through the call. */
export function linkLabel(_t: Translate, direct: RemotePlayDirect | null): string {
    if (!direct) return _t("desktop|remote_play|stats_through_call");
    return direct.relayed ? _t("desktop|remote_play|stats_relayed") : _t("desktop|remote_play|direct");
}

/** A direct connection's figures in one line, leaving out those not known yet. */
export function directSummary(_t: Translate, direct: RemotePlayDirect): string {
    const parts = [linkLabel(_t, direct)];
    if (direct.fps !== null) parts.push(_t("desktop|remote_play|stats_fps", { fps: Math.round(direct.fps) }));
    if (direct.codec) parts.push(direct.codec);
    if (direct.kbps !== null) {
        parts.push(_t("desktop|remote_play|stats_mbps", { mbps: (direct.kbps / 1000).toFixed(1) }));
    }
    if (direct.rttMs !== null) {
        parts.push(_t("desktop|remote_play|stats_network", { ms: Math.round(direct.rttMs) }));
    }
    if (direct.encodeMs !== null) {
        parts.push(_t("desktop|remote_play|stats_encode", { ms: direct.encodeMs.toFixed(1) }));
    }
    if (direct.decodeMs !== null) {
        parts.push(_t("desktop|remote_play|stats_decode", { ms: direct.decodeMs.toFixed(1) }));
    }
    if (direct.lossPercent !== null && direct.lossPercent >= 0.05) {
        parts.push(_t("desktop|remote_play|stats_loss", { percent: `${direct.lossPercent.toFixed(1)}%` }));
    }
    return parts.join(" · ");
}

const ms = (_t: Translate, value: number | null, digits = 0): string | null =>
    value === null ? null : _t("desktop|remote_play|stats_ms", { ms: value.toFixed(digits) });

/**
 * The connection's figures over the game, out of the way of the pointer: how the game gets here, how long it takes,
 * and how smooth and sharp it is. For finding out why a game feels slow.
 */
export function StatsOverlay({ state }: { state: Playing }): JSX.Element {
    const { translate: _t } = useI18n();
    const direct = state.direct;
    const rows: [string, string | null][] = [
        [_t("desktop|remote_play|stats_connection"), linkLabel(_t, direct)],
        [_t("desktop|remote_play|stats_network_label"), ms(_t, direct?.rttMs ?? null)],
        [_t("desktop|remote_play|stats_controller_label"), ms(_t, state.roundTripMs)],
    ];
    if (direct) {
        rows.push(
            [
                _t("desktop|remote_play|stats_frame_rate"),
                direct.fps === null ? null : _t("desktop|remote_play|stats_fps", { fps: Math.round(direct.fps) }),
            ],
            [_t("desktop|remote_play|stats_decode_label"), ms(_t, direct.decodeMs, 1)],
            [_t("desktop|remote_play|stats_buffer_label"), ms(_t, direct.bufferMs, 1)],
            [
                _t("desktop|remote_play|stats_bitrate"),
                direct.kbps === null
                    ? null
                    : _t("desktop|remote_play|stats_mbps", { mbps: (direct.kbps / 1000).toFixed(1) }),
            ],
            [
                _t("desktop|remote_play|stats_resolution"),
                direct.width === null || direct.height === null ? null : `${direct.width}×${direct.height}`,
            ],
            [_t("desktop|remote_play|stats_codec"), direct.codec],
            [
                _t("desktop|remote_play|stats_loss_label"),
                direct.lossPercent === null ? null : `${direct.lossPercent.toFixed(1)}%`,
            ],
        );
    }
    return (
        <dl
            className={styles.statsOverlay}
            aria-label={_t("desktop|remote_play|stats_title")}
            data-testid="remote-play-stats"
        >
            {rows.map(([label, value]) => (
                <div key={label} className={styles.statsRow}>
                    <dt>{label}</dt>
                    <dd>{value ?? "–"}</dd>
                </div>
            ))}
        </dl>
    );
}
