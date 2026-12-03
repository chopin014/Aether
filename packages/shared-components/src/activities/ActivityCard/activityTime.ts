/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type I18nApi } from "../../core/i18n/I18nApi";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

/**
 * A running time as a clock, like Discord's: `4:05` under an hour, `1:04:05` above. Negative durations count as zero.
 */
export function formatActivityClock(durationMs: number): string {
    const total = Math.max(0, Math.floor(durationMs / SECOND));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor(total / 60) % 60;
    const seconds = total % 60;
    const pad = (value: number): string => String(value).padStart(2, "0");
    return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * How long ago something happened, as short as Discord writes it: seconds and minutes under an hour, hours under
 * 12 hours, days under 9 days, weeks under 4 weeks, then months.
 */
export function formatActivityAgo(i18n: Pick<I18nApi, "translate">, thenMs: number, nowMs: number): string {
    const _t = i18n.translate;
    const ago = Math.max(0, nowMs - thenMs);
    if (ago < MINUTE) return _t("activities|ago|seconds", { count: Math.floor(ago / SECOND) });
    if (ago < HOUR) return _t("activities|ago|minutes", { count: Math.round(ago / MINUTE) });
    if (ago < 12 * HOUR) return _t("activities|ago|hours", { count: Math.round(ago / HOUR) });
    if (ago < 9 * DAY) return _t("activities|ago|days", { count: Math.round(ago / DAY) });
    if (ago < 4 * WEEK) return _t("activities|ago|weeks", { count: Math.round(ago / WEEK) });
    return _t("activities|ago|months", { count: Math.max(1, Math.round(ago / MONTH)) });
}

/** "7 months", "3 weeks" or "5 days": the largest whole unit since a date, for "Back after …". */
export function formatActivityGap(i18n: Pick<I18nApi, "translate">, thenMs: number, nowMs: number): string {
    const _t = i18n.translate;
    const gap = Math.max(0, nowMs - thenMs);
    if (gap >= MONTH) return _t("activities|gap|months", { count: Math.floor(gap / MONTH) });
    if (gap >= WEEK) return _t("activities|gap|weeks", { count: Math.floor(gap / WEEK) });
    return _t("activities|gap|days", { count: Math.max(1, Math.floor(gap / DAY)) });
}
