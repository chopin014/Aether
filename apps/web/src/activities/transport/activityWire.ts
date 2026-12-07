/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    ActivityKind,
    type ActivityJoin,
    type GamePlatform,
    type RecentActivityBadge,
    type RecentActivityEntry,
    type UserActivity,
} from "../presence/UserActivity";

/** Encrypted to-device event carrying someone's activity. Aether's own; not part of the Matrix specification. */
export const ACTIVITY_EVENT_TYPE = "io.aether.activity";
export const ACTIVITY_WIRE_VERSION = 1;

/** A running client repeats its activity this often (with presence), so receivers can tell it is still true. */
export const ACTIVITY_HEARTBEAT_MS = 4.5 * 60 * 1000;
/** Receivers trust an activity this long after receiving it: two missed heartbeats plus slack. */
export const ACTIVITY_TTL_MS = 12 * 60 * 1000;
/** Upper bound on people one update is encrypted for; friends first, then smaller Spaces. */
export const MAX_ACTIVITY_RECIPIENTS = 400;
/** At most this many updates per window (Discord allows 5 presence updates per 20 seconds). */
export const SEND_BURST = 5;
export const SEND_WINDOW_MS = 20_000;

const KINDS = new Set<number>([
    ActivityKind.Playing,
    ActivityKind.Streaming,
    ActivityKind.Listening,
    ActivityKind.Watching,
    ActivityKind.Competing,
]);
const PLATFORMS = new Set<string>([
    "steam",
    "proton",
    "heroic",
    "lutris",
    "bottles",
    "flatpak",
    "wine",
    "native",
    "battlenet",
    "epic",
    "gog",
    "xbox",
    "other",
]);
const MAX_ACTIVITIES = 5;
const MAX_RECENT = 20;

/** Content of an {@link ACTIVITY_EVENT_TYPE} event. */
export interface ActivityWireContent {
    v: typeof ACTIVITY_WIRE_VERSION;
    /** Sender's clock when sent (ms). */
    ts: number;
    /** How long from receipt the receiver should show these activities. */
    ttl_ms: number;
    activities: WireActivity[];
    /** Recent activity for the profile; only sent to people allowed to see it. Absent = unchanged/not shared. */
    recent?: WireRecent[];
}

/** An activity as sent: {@link UserActivity} without the receiver-side timing fields. */
export type WireActivity = Omit<UserActivity, "updatedAt" | "expiresAt">;
export type WireRecent = RecentActivityEntry;

function text(value: unknown, max: number, min = 1): string | undefined {
    return typeof value === "string" && value.trim().length >= min ? value.trim().slice(0, max) : undefined;
}

/** The latest time a JavaScript date can hold; anything later would show as an invalid date. */
const MAX_TIME = 8.64e15;

function time(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_TIME ? value : undefined;
}

/**
 * Images must be mxc: media, loaded through the person's own homeserver. An https: image would be fetched from a
 * server the sender picks and tell it the viewer's address; anything else (data:, Discord asset keys) is dropped too.
 */
function mediaUrl(value: unknown): string | undefined {
    const url = text(value, 1024);
    return url && /^mxc:\/\/[^/\s]+\/[A-Za-z0-9_-]+$/.test(url) ? url : undefined;
}

/** Links are opened only on a click, and only https: ones; javascript:, data: and the rest are dropped. */
function linkUrl(value: unknown): string | undefined {
    const url = text(value, 1024);
    return url && /^https:\/\/[^\s]+$/i.test(url) ? url : undefined;
}

function parseJoin(value: unknown): ActivityJoin | undefined {
    if (!value || typeof value !== "object") return undefined;
    const j = value as Record<string, unknown>;
    if (j.kind === "ask") return { kind: "ask" };
    if (j.kind === "voice" && typeof j.roomId === "string" && j.roomId.startsWith("!"))
        return { kind: "voice", roomId: j.roomId };
    if (j.kind === "url") {
        const url = text(j.url, 512);
        // Game join links are usually custom schemes (steam://joinlobby/…); never javascript: or data:.
        if (url && /^(https:|steam:\/\/|com\.epicgames\.launcher:\/\/|heroic:\/\/)/i.test(url))
            return { kind: "url", url };
    }
    return undefined;
}

/** Validate one untrusted activity; undefined when it is unusable. */
export function parseWireActivity(value: unknown): WireActivity | undefined {
    if (!value || typeof value !== "object") return undefined;
    const a = value as Record<string, unknown>;
    const name = text(a.name, 128);
    const id = text(a.id, 200);
    if (!name || !id || typeof a.kind !== "number" || !KINDS.has(a.kind)) return undefined;
    const origin =
        a.origin === "detected" || a.origin === "rich-presence" || a.origin === "media" || a.origin === "aether"
            ? a.origin
            : "detected";
    const activity: WireActivity = { id, kind: a.kind, name, origin };
    const details = text(a.details, 128, 2);
    const state = text(a.state, 128, 2);
    if (details) activity.details = details;
    if (state) activity.state = state;
    const startedAt = time(a.startedAt);
    const endsAt = time(a.endsAt);
    if (startedAt) activity.startedAt = startedAt;
    if (endsAt) activity.endsAt = endsAt;
    if (a.assets && typeof a.assets === "object") {
        const s = a.assets as Record<string, unknown>;
        const assets = {
            largeImageUrl: mediaUrl(s.largeImageUrl),
            largeText: text(s.largeText, 128, 2),
            smallImageUrl: mediaUrl(s.smallImageUrl),
            smallText: text(s.smallText, 128, 2),
        };
        const kept = Object.fromEntries(Object.entries(assets).filter(([, v]) => v !== undefined));
        if (Object.keys(kept).length) activity.assets = kept;
    }
    if (a.party && typeof a.party === "object") {
        const p = a.party as Record<string, unknown>;
        const size = typeof p.size === "number" && p.size >= 0 && p.size < 10_000 ? Math.floor(p.size) : undefined;
        const max = typeof p.max === "number" && p.max > 0 && p.max < 10_000 ? Math.floor(p.max) : undefined;
        const partyId = text(p.id, 128);
        if (size !== undefined || max !== undefined || partyId) {
            activity.party = {
                ...(partyId ? { id: partyId } : {}),
                ...(size !== undefined ? { size } : {}),
                ...(max !== undefined ? { max } : {}),
            };
        }
    }
    if (Array.isArray(a.buttons)) {
        const buttons = a.buttons
            .slice(0, 2)
            .map((b) => {
                const button = (b ?? {}) as Record<string, unknown>;
                const label = text(button.label, 32);
                const url = linkUrl(button.url);
                return label && url ? { label, url } : undefined;
            })
            .filter((b): b is { label: string; url: string } => b !== undefined);
        if (buttons.length) activity.buttons = buttons;
    }
    const join = parseJoin(a.join);
    if (join) activity.join = join;
    if (a.game && typeof a.game === "object") {
        const g = a.game as Record<string, unknown>;
        const game = {
            ...(text(g.id, 64) ? { id: text(g.id, 64) } : {}),
            ...(typeof g.steamAppId === "number" && Number.isInteger(g.steamAppId) && g.steamAppId > 0
                ? { steamAppId: g.steamAppId }
                : {}),
            ...(typeof g.platform === "string" && PLATFORMS.has(g.platform)
                ? { platform: g.platform as GamePlatform }
                : {}),
            ...(mediaUrl(g.iconUrl) ? { iconUrl: mediaUrl(g.iconUrl) } : {}),
        };
        if (Object.keys(game).length) activity.game = game;
    }
    const applicationId = text(a.applicationId, 32);
    if (applicationId && /^\d+$/.test(applicationId)) activity.applicationId = applicationId;
    return activity;
}

function parseBadge(value: unknown): RecentActivityBadge | undefined {
    if (!value || typeof value !== "object") return undefined;
    const b = value as Record<string, unknown>;
    const n = (v: unknown): number | undefined =>
        typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
    switch (b.kind) {
        case "new-player":
            return { kind: "new-player" };
        case "returning":
            return n(b.lastPlayedAt) ? { kind: "returning", lastPlayedAt: n(b.lastPlayedAt)! } : undefined;
        case "streak":
            return n(b.days) ? { kind: "streak", days: Math.floor(n(b.days)!) } : undefined;
        case "marathon":
            return n(b.hours) ? { kind: "marathon", hours: Math.floor(n(b.hours)!) } : undefined;
        case "tracks-this-week":
            return n(b.count) ? { kind: "tracks-this-week", count: Math.floor(n(b.count)!) } : undefined;
        case "most-played":
            return n(b.hours) ? { kind: "most-played", hours: Math.floor(n(b.hours)!) } : undefined;
        default:
            return undefined;
    }
}

/** Validate one untrusted recent-activity entry. */
export function parseWireRecent(value: unknown): WireRecent | undefined {
    if (!value || typeof value !== "object") return undefined;
    const r = value as Record<string, unknown>;
    const id = text(r.id, 200);
    const name = text(r.name, 128);
    const lastSeenAt = time(r.lastSeenAt);
    if (!id || !name || !lastSeenAt || typeof r.kind !== "number" || !KINDS.has(r.kind)) return undefined;
    const entry: WireRecent = {
        id,
        kind: r.kind,
        name,
        lastSeenAt,
        badges: Array.isArray(r.badges)
            ? r.badges
                  .slice(0, 4)
                  .map(parseBadge)
                  .filter((b): b is RecentActivityBadge => !!b)
            : [],
    };
    const details = text(r.details, 128, 2);
    const state = text(r.state, 128, 2);
    const iconUrl = mediaUrl(r.iconUrl);
    if (details) entry.details = details;
    if (state) entry.state = state;
    if (iconUrl) entry.iconUrl = iconUrl;
    if (typeof r.platform === "string" && PLATFORMS.has(r.platform)) entry.platform = r.platform as GamePlatform;
    return entry;
}

/** Validate untrusted event content. Unknown versions, missing timing and malformed lists are rejected. */
export function parseActivityContent(content: unknown): ActivityWireContent | undefined {
    if (!content || typeof content !== "object") return undefined;
    const c = content as Record<string, unknown>;
    if (c.v !== ACTIVITY_WIRE_VERSION || !time(c.ts) || !time(c.ttl_ms) || !Array.isArray(c.activities))
        return undefined;
    const parsed: ActivityWireContent = {
        v: ACTIVITY_WIRE_VERSION,
        ts: c.ts as number,
        // A sender cannot pin its activity forever.
        ttl_ms: Math.min(c.ttl_ms as number, ACTIVITY_TTL_MS),
        activities: c.activities
            .slice(0, MAX_ACTIVITIES)
            .map(parseWireActivity)
            .filter((a): a is WireActivity => !!a),
    };
    if (Array.isArray(c.recent)) {
        parsed.recent = c.recent
            .slice(0, MAX_RECENT)
            .map(parseWireRecent)
            .filter((r): r is WireRecent => !!r);
    }
    return parsed;
}

/** Strip receiver-side fields for sending. */
export function toWire(activity: UserActivity): WireActivity {
    const { updatedAt: _u, expiresAt: _e, ...wire } = activity;
    return wire;
}
