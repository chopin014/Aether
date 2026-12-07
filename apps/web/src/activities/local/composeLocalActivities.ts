/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { DesktopActivitiesState, DesktopRichPresence, DesktopRunningGame } from "shared-types";

import { ACTIVITY_TTL_MS } from "../transport/activityWire";
import { ActivityKind, type UserActivity } from "../presence/UserActivity";

/** The person's choices for one detected game. */
export interface GameSetting {
    /** Shown to others; when false the game is recognised but never shared. Default true. */
    sharing?: boolean;
    hideFromHistory?: boolean;
}

const RP_KIND: Record<DesktopRichPresence["type"], ActivityKind> = {
    0: ActivityKind.Playing,
    2: ActivityKind.Listening,
    3: ActivityKind.Watching,
    5: ActivityKind.Competing,
};

function steamAppId(game: DesktopRunningGame): number | undefined {
    if (game.store?.distributor !== "steam") return undefined;
    const id = Number(game.store.id);
    return Number.isInteger(id) && id > 0 ? id : undefined;
}

function fromPresence(
    rp: DesktopRichPresence,
    base: Omit<UserActivity, "id" | "kind" | "name" | "origin">,
    name: string,
    key: string,
): UserActivity {
    const activity: UserActivity = {
        ...base,
        id: `rich-presence:${key}:${rp.startedAt ?? base.startedAt ?? 0}`,
        kind: RP_KIND[rp.type],
        name,
        origin: "rich-presence",
        applicationId: /^\d+$/.test(rp.clientId) ? rp.clientId : undefined,
    };
    if (rp.details) activity.details = rp.details;
    if (rp.state) activity.state = rp.state;
    if (rp.startedAt) activity.startedAt = rp.startedAt;
    if (rp.endsAt) activity.endsAt = rp.endsAt;
    if (rp.party) activity.party = rp.party;
    if (rp.buttons?.length) activity.buttons = rp.buttons;
    if (rp.joinable) activity.join = { kind: "ask" };
    if (rp.largeText || rp.smallText) {
        activity.assets = {
            ...activity.assets,
            ...(rp.largeText ? { largeText: rp.largeText } : {}),
            ...(rp.smallText ? { smallText: rp.smallText } : {}),
        };
    }
    if (!activity.applicationId) delete activity.applicationId;
    return activity;
}

/** Whether one of the activities made here comes from the running game with this key. */
export function isFromGame(activity: Pick<UserActivity, "id">, gameKey: string): boolean {
    return activity.id.startsWith(`detected:${gameKey}:`) || activity.id.startsWith(`rich-presence:${gameKey}:`);
}

/**
 * The person's current activities from what the desktop host reports: detected games (with their Rich Presence when a
 * game sends it; Rich Presence replaces plain detection as on Discord), Rich Presence from apps that are not detected
 * games, and music. Games the person chose not to share are left out here, before any privacy filtering.
 */
export function composeLocalActivities(
    state: DesktopActivitiesState | null,
    settings: Record<string, GameSetting>,
    icons: Record<string, string>,
    now: number,
): UserActivity[] {
    if (!state) return [];
    const expiresAt = now + ACTIVITY_TTL_MS;
    const activities: UserActivity[] = [];
    const usedPresence = new Set<number>();

    for (const game of state.games) {
        if (settings[game.key]?.sharing === false) continue;
        const icon = icons[game.key];
        const base = {
            startedAt: game.startedAt,
            game: {
                ...(game.gameId ? { id: game.gameId } : {}),
                ...(steamAppId(game) ? { steamAppId: steamAppId(game) } : {}),
                platform: game.platform,
                ...(icon ? { iconUrl: icon } : {}),
            },
            ...(icon ? { assets: { largeImageUrl: icon } } : {}),
            updatedAt: now,
            expiresAt,
        };
        const rp = state.richPresence.find((p) => p.gameKey === game.key);
        if (rp) {
            usedPresence.add(rp.connectionId);
            activities.push(fromPresence(rp, base, game.name, game.key));
        } else {
            activities.push({
                ...base,
                id: `detected:${game.key}:${game.startedAt}`,
                kind: ActivityKind.Playing,
                name: game.name,
                origin: "detected",
            });
        }
    }

    for (const rp of state.richPresence) {
        // Rich Presence from a game the person chose not to share stays private too, not shown as a separate app.
        if (rp.gameKey && settings[rp.gameKey]?.sharing === false) continue;
        if (usedPresence.has(rp.connectionId) || !rp.name) continue;
        activities.push(fromPresence(rp, { updatedAt: now, expiresAt }, rp.name, `rpc:${rp.clientId}`));
    }

    if (state.media) {
        const m = state.media;
        activities.push({
            id: `media:${m.player}:${m.startedAt}`,
            kind: ActivityKind.Listening,
            name: m.playerName,
            details: m.title,
            ...(m.artist ? { state: m.artist } : {}),
            startedAt: m.startedAt,
            ...(m.endsAt ? { endsAt: m.endsAt } : {}),
            ...(m.album ? { assets: { largeText: m.album } } : {}),
            origin: "media",
            updatedAt: now,
            expiresAt,
        });
    }
    return activities;
}
