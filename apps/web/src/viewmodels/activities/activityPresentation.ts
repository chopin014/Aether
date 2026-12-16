import {
    type ActivityCardData,
    type ActivityCardKind,
    type ActivityStatusItem,
    type RecentActivityItem,
} from "@element-hq/web-shared-components";

import {
    ActivityKind,
    type GamePlatform,
    type RecentActivityEntry,
    type UserActivity,
} from "../../activities/presence/UserActivity";
import { _t } from "../../languageHandler";
import { mediaFromMxc } from "../../customisations/Media";
import SpotifyLogo from "../../../res/img/activities/spotify.svg";
import TidalLogo from "../../../res/img/activities/tidal.svg";
import YouTubeMusicLogo from "../../../res/img/activities/youtube-music.svg";

/** Logos shipped with the app for music services, by the player id in a music activity's id (`media:spotify:…`). */
const PLAYER_LOGOS: [RegExp, string][] = [
    [/^spotify([.-]|$)/, SpotifyLogo],
    [/^(youtubemusic|youtube-music)([.-]|$)/, YouTubeMusicLogo],
    [/^tidal[-_]hifi([.-]|$)/, TidalLogo],
];

/** The card kind for an activity kind. */
export function cardKind(kind: ActivityKind): ActivityCardKind {
    switch (kind) {
        case ActivityKind.Playing:
            return "playing";
        case ActivityKind.Streaming:
            return "streaming";
        case ActivityKind.Listening:
            return "listening";
        case ActivityKind.Watching:
            return "watching";
        case ActivityKind.Competing:
            return "competing";
    }
}

/** Which activity wins the one line under a name: a stream, then a game, then music, then video. */
const PRIORITY: Record<ActivityKind, number> = {
    [ActivityKind.Streaming]: 0,
    [ActivityKind.Playing]: 1,
    [ActivityKind.Competing]: 2,
    [ActivityKind.Listening]: 3,
    [ActivityKind.Watching]: 4,
};

/** Activities in the order the member list names them, most important first; equal kinds by start time. */
export function sortByImportance(activities: UserActivity[]): UserActivity[] {
    return [...activities].sort(
        (a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity),
    );
}

/** The most important thing someone is doing, if anything. */
export function primaryActivity(activities: UserActivity[]): UserActivity | undefined {
    return sortByImportance(activities)[0];
}

/** A launcher's name for people. Brand names stay as they are. */
export function platformLabel(platform: GamePlatform | undefined): string | undefined {
    switch (platform) {
        case undefined:
            return undefined;
        case "steam":
            return "Steam";
        case "proton":
            return "Proton";
        case "heroic":
            return "Heroic";
        case "lutris":
            return "Lutris";
        case "bottles":
            return "Bottles";
        case "flatpak":
            return "Flatpak";
        case "wine":
            return "Wine";
        case "battlenet":
            return "Battle.net";
        case "epic":
            return "Epic";
        case "gog":
            return "GOG";
        case "xbox":
            return "Xbox";
        case "native":
            return _t("activities|platform_native");
        case "other":
            return _t("activities|platform_other");
    }
}

/** Only web links open from an activity; anything else a game supplied is ignored. */
export function isSafeLink(url: string): boolean {
    try {
        const { protocol } = new URL(url);
        return protocol === "https:" || protocol === "http:";
    } catch {
        return false;
    }
}

/** What an activity card shows for this activity. */
export function toCardData(activity: UserActivity): ActivityCardData {
    return {
        id: activity.id,
        kind: cardKind(activity.kind),
        name: activity.name,
        details: activity.details,
        state: activity.state,
        partySize: activity.party?.size,
        partyMax: activity.party?.max,
        startedAt: activity.startedAt,
        endsAt: activity.endsAt,
        imageUrl: activityPicture(activity),
        imageText: activity.assets?.largeText,
        badgeImageUrl: activityImageUrl(activity.assets?.smallImageUrl, 32),
        badgeText: activity.assets?.smallText,
        platformLabel: platformLabel(activity.game?.platform),
        buttons: activity.buttons?.filter((button) => isSafeLink(button.url)).slice(0, 2),
        join: activity.join ? (activity.join.kind === "ask" ? "ask" : "join") : undefined,
    };
}

/**
 * The picture for an activity: its own image or its game's icon, else the logo of the music service playing. Shared
 * images are always `mxc://` media, so a music service's logo comes with the app rather than with the activity.
 */
export function activityPicture(activity: UserActivity, size = 96): string | undefined {
    const own = activityImageUrl(activity.assets?.largeImageUrl ?? activity.game?.iconUrl, size);
    if (own || activity.kind !== ActivityKind.Listening || activity.origin !== "media") return own;
    const player = activity.id.split(":")[1]?.toLowerCase() ?? "";
    return PLAYER_LOGOS.find(([pattern]) => pattern.test(player))?.[1];
}

/**
 * A URL an image element can load: game icons are uploaded to the sharer's homeserver as `mxc://` and fetched through
 * the authenticated media API; https links pass through; anything else is dropped.
 */
export function activityImageUrl(url: string | undefined, size = 96): string | undefined {
    if (!url) return undefined;
    if (url.startsWith("mxc://")) return mediaFromMxc(url).getSquareThumbnailHttp(size) ?? undefined;
    return /^https:\/\//i.test(url) ? url : undefined;
}

/** What a recent-activity row shows for this entry. */
export function toRecentItem(entry: RecentActivityEntry): RecentActivityItem {
    return {
        id: entry.id,
        kind: cardKind(entry.kind),
        name: entry.name,
        detail: entry.details ?? entry.state,
        imageUrl: activityImageUrl(entry.iconUrl),
        platformLabel: platformLabel(entry.platform),
        lastSeenAt: entry.lastSeenAt,
        badges: entry.badges,
    };
}

/** The member list line for someone: their activities in order, then the voice channel they are in. */
export function statusItems(activities: UserActivity[], voiceChannel?: string): ActivityStatusItem[] {
    const items: ActivityStatusItem[] = [];
    const seen = new Set<string>();
    for (const activity of sortByImportance(activities)) {
        // The same game reported twice (detected and by Rich Presence) is named once.
        const key = `${activity.kind}:${activity.name.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ kind: cardKind(activity.kind), name: activity.name });
    }
    if (voiceChannel) items.push({ kind: "voice", name: voiceChannel });
    return items;
}

/** A key that puts people doing the same thing together. */
export function groupKey(activity: UserActivity): string {
    return `${activity.kind}:${activity.game?.steamAppId ?? activity.name.trim().toLowerCase()}`;
}

/** When the first of these people's activities expires, so a list can drop it on time; undefined if none will. */
export function nextActivityExpiry(
    getActivities: (userId: string) => UserActivity[],
    userIds: Iterable<string>,
): number | undefined {
    let next: number | undefined;
    for (const userId of userIds) {
        for (const activity of getActivities(userId)) {
            if (next === undefined || activity.expiresAt < next) next = activity.expiresAt;
        }
    }
    return next;
}
