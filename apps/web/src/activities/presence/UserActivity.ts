/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * What someone is doing, in the shape Discord's Rich Presence uses, so detected games, Rich Presence apps and media
 * players can all be described the same way. The numeric values match Discord's activity `type`.
 */
export enum ActivityKind {
    Playing = 0,
    Streaming = 1,
    Listening = 2,
    Watching = 3,
    Competing = 5,
}

/** Where an activity came from on the sender's computer. */
export type ActivityOrigin = "detected" | "rich-presence" | "media" | "aether";

/** The store or launcher a game runs from. Linux launchers are named so people can tell Proton from native. */
export type GamePlatform =
    | "steam"
    | "proton"
    | "heroic"
    | "lutris"
    | "bottles"
    | "flatpak"
    | "wine"
    | "native"
    | "battlenet"
    | "epic"
    | "gog"
    | "xbox"
    | "other";

/** Pictures for the activity. Only `https:` and `mxc:` URLs; Discord asset keys are never fetched. */
export interface ActivityAssets {
    largeImageUrl?: string;
    largeText?: string;
    smallImageUrl?: string;
    smallText?: string;
}

/** A group playing together, such as "2 of 4". */
export interface ActivityParty {
    id?: string;
    size?: number;
    max?: number;
}

/** A link button supplied by a Rich Presence app. At most two per activity. */
export interface ActivityButton {
    label: string;
    url: string;
}

/** How someone who can see the activity may join it. */
export type ActivityJoin =
    /** The sharer's Aether voice channel. */
    | { kind: "voice"; roomId: string }
    /** A launcher link the game supplied, such as `steam://joinlobby/…`. */
    | { kind: "url"; url: string }
    /** Viewers may ask in a direct message; nothing joins automatically. */
    | { kind: "ask" };

/** Which game an activity is about, when the detector knows. */
export interface ActivityGame {
    id?: string;
    steamAppId?: number;
    platform?: GamePlatform;
    iconUrl?: string;
}

/** One thing a person is doing right now. */
export interface UserActivity {
    /** Stable while the activity lasts. */
    id: string;
    kind: ActivityKind;
    /** Game, app or service name, 1–128 characters. */
    name: string;
    /** First line of detail, such as a map or a track title. */
    details?: string;
    /** Second line of detail, such as "In a group" or an artist. */
    state?: string;
    /** Milliseconds since the epoch. */
    startedAt?: number;
    /** Milliseconds since the epoch; media with an end shows the time left. */
    endsAt?: number;
    assets?: ActivityAssets;
    party?: ActivityParty;
    buttons?: ActivityButton[];
    join?: ActivityJoin;
    /** Where a stream can be watched. */
    url?: string;
    origin: ActivityOrigin;
    game?: ActivityGame;
    /** The Rich Presence client id, if any. Opaque. */
    applicationId?: string;
    /** When the sender's client last confirmed this activity. */
    updatedAt: number;
    /** The activity is hidden after this time unless it is confirmed again, so a crashed game does not linger. */
    expiresAt: number;
}

/** Something notable about a past activity, worked out on the sharer's own device. */
export type RecentActivityBadge =
    | { kind: "new-player" }
    | { kind: "returning"; lastPlayedAt: number }
    | { kind: "streak"; days: number }
    | { kind: "marathon"; hours: number }
    | { kind: "tracks-this-week"; count: number }
    | { kind: "most-played"; hours: number };

/** One game or app in someone's recent activity. */
export interface RecentActivityEntry {
    id: string;
    kind: ActivityKind;
    name: string;
    details?: string;
    state?: string;
    iconUrl?: string;
    platform?: GamePlatform;
    /** When it ended, or now if it is still going. */
    lastSeenAt: number;
    badges: RecentActivityBadge[];
}

/** Whether the activity is still confirmed at the given time. */
export function isActivityFresh(activity: UserActivity, now: number): boolean {
    return activity.expiresAt > now;
}
