import { ActivityKind, type RecentActivityEntry, type UserActivity } from "./UserActivity";

/** Who may see what someone is doing. */
export type ActivityAudience = "friends-and-spaces" | "friends" | "nobody";

/** Whether activity is shared in Spaces that have no override: all of them, small ones, or none. */
export type SpaceSharingDefault = "all" | "small" | "none";

/** Who may see the recent activity on a profile: friends, the same people as live activity, or nobody. */
export type HistoryAudience = "friends" | "same" | "nobody";

/** The kinds of activity a person can choose to share or keep to themselves. */
export interface SharedActivityKinds {
    playing: boolean;
    listening: boolean;
    watching: boolean;
    streaming: boolean;
}

/**
 * A person's choices about sharing what they do. Sharing is on by default and every part can be turned off, except
 * music, which is shared only once the person turns it on, as Discord shares Spotify only after it is connected.
 */
export interface ActivityPrivacy {
    /** The main switch. */
    sharing: boolean;
    /** Sharing is paused until this time, in milliseconds since the epoch. */
    pausedUntil?: number;
    audience: ActivityAudience;
    spaceDefault: SpaceSharingDefault;
    /** A Space with at most this many members counts as small. */
    smallSpaceLimit: number;
    /** Space room ID to whether activity is shared there, overriding the default. */
    spaceOverrides: Record<string, boolean>;
    /** People who never see the activity, whatever else is chosen. */
    hiddenFrom: string[];
    kinds: SharedActivityKinds;
    /** Share Rich Presence details, party size, buttons and pictures; otherwise only the name is shared. */
    showDetails: boolean;
    /** People who can see the activity may ask to join it. */
    allowAskToJoin: boolean;
    /** Friends may join a joinable activity without asking first. */
    friendsJoinWithoutAsking: boolean;
    /** Keep recent activity on the profile. */
    keepHistory: boolean;
    historyAudience: HistoryAudience;
}

/** Pause value that lasts until the person resumes sharing. */
export const PAUSE_INDEFINITELY = Number.MAX_SAFE_INTEGER;

/** Spaces with at most this many members are small, like Discord's 200-member line for sharing. */
export const DEFAULT_SMALL_SPACE_LIMIT = 200;

/** The choices a new person starts with: share with friends and small Spaces, music off; every change is one tap. */
export const DEFAULT_ACTIVITY_PRIVACY: ActivityPrivacy = {
    sharing: true,
    audience: "friends-and-spaces",
    spaceDefault: "small",
    smallSpaceLimit: DEFAULT_SMALL_SPACE_LIMIT,
    spaceOverrides: {},
    hiddenFrom: [],
    kinds: { playing: true, listening: false, watching: true, streaming: true },
    showDetails: true,
    allowAskToJoin: true,
    friendsJoinWithoutAsking: false,
    keepHistory: true,
    historyAudience: "friends",
};

/** The choices as saved: what the person changed, plus whether music sharing is their own choice. */
export interface SavedActivityPrivacy extends Partial<ActivityPrivacy> {
    /**
     * Set with every change to the shared kinds, to the music switch's value. Saved choices without it come from
     * versions that shared music by default, so their music value was not chosen and does not count.
     */
    listeningOptIn?: boolean;
}

/** The saved choices with defaults for everything not saved. Music is shared only when the person turned it on. */
export function privacyFromSaved(saved: SavedActivityPrivacy): ActivityPrivacy {
    const { listeningOptIn, ...choices } = saved;
    const kinds = { ...DEFAULT_ACTIVITY_PRIVACY.kinds, ...choices.kinds };
    return {
        ...DEFAULT_ACTIVITY_PRIVACY,
        ...choices,
        kinds: { ...kinds, listening: listeningOptIn === true && kinds.listening },
    };
}

/** A change to save, marking the music switch's value as the person's own choice when the shared kinds change. */
export function savedPrivacyChange(change: Partial<ActivityPrivacy>): SavedActivityPrivacy {
    return change.kinds ? { ...change, listeningOptIn: change.kinds.listening } : change;
}

/** Someone who might see the activity, described by how they know the person sharing it. */
export type ActivityViewer =
    | { relation: "friend"; userId?: string }
    | { relation: "space-member"; spaceId: string; memberCount: number; userId?: string }
    | { relation: "other"; userId?: string };

/** Whether sharing is paused at the given time. */
export function isSharingPaused(privacy: ActivityPrivacy, now: number): boolean {
    return privacy.pausedUntil !== undefined && privacy.pausedUntil > now;
}

/** Whether activity is shared with members of a Space, from its override or the default for its size. */
export function isSharedInSpace(privacy: ActivityPrivacy, spaceId: string, memberCount: number): boolean {
    const override = privacy.spaceOverrides[spaceId];
    if (override !== undefined) return override;
    switch (privacy.spaceDefault) {
        case "all":
            return true;
        case "small":
            return memberCount <= privacy.smallSpaceLimit;
        case "none":
            return false;
    }
}

/** Whether this viewer may see any live activity at all. */
export function canSeeActivity(privacy: ActivityPrivacy, viewer: ActivityViewer, now: number): boolean {
    if (!privacy.sharing || isSharingPaused(privacy, now) || privacy.audience === "nobody") return false;
    if (viewer.userId && privacy.hiddenFrom.includes(viewer.userId)) return false;
    switch (viewer.relation) {
        case "friend":
            return true;
        case "space-member":
            return (
                privacy.audience === "friends-and-spaces" &&
                isSharedInSpace(privacy, viewer.spaceId, viewer.memberCount)
            );
        case "other":
            return false;
    }
}

/**
 * Whether this viewer may see the recent activity on the profile. The Matrix transport uses it to pick who receives
 * the history; nothing in the UI sends history yet.
 * @public
 */
export function canSeeRecentActivity(privacy: ActivityPrivacy, viewer: ActivityViewer, now: number): boolean {
    if (!privacy.keepHistory || !privacy.sharing || isSharingPaused(privacy, now)) return false;
    if (viewer.userId && privacy.hiddenFrom.includes(viewer.userId)) return false;
    switch (privacy.historyAudience) {
        case "nobody":
            return false;
        case "friends":
            return viewer.relation === "friend";
        case "same":
            return canSeeActivity(privacy, viewer, now);
    }
}

/**
 * The recent activity this viewer receives: none unless they may see it, only the kinds that are shared, and only
 * names when details are not shared (no track titles or artists).
 */
export function recentForViewer(
    privacy: ActivityPrivacy,
    viewer: ActivityViewer,
    recent: RecentActivityEntry[],
    now: number,
): RecentActivityEntry[] {
    if (!canSeeRecentActivity(privacy, viewer, now)) return [];
    return recent
        .filter((entry) => isKindShared(privacy, entry.kind))
        .map((entry) => {
            if (privacy.showDetails) return entry;
            const { details: _details, state: _state, ...rest } = entry;
            return rest;
        });
}

/** Whether a kind of activity is one the person shares. */
export function isKindShared(privacy: ActivityPrivacy, kind: ActivityKind): boolean {
    switch (kind) {
        case ActivityKind.Playing:
        case ActivityKind.Competing:
            return privacy.kinds.playing;
        case ActivityKind.Listening:
            return privacy.kinds.listening;
        case ActivityKind.Watching:
            return privacy.kinds.watching;
        case ActivityKind.Streaming:
            return privacy.kinds.streaming;
    }
}

/**
 * The activities this viewer receives: nothing they may not see, only the kinds that are shared, and only the name
 * when details are not shared. The settings preview uses this too, so it shows exactly what is sent.
 */
export function activitiesForViewer(
    privacy: ActivityPrivacy,
    viewer: ActivityViewer,
    activities: UserActivity[],
    now: number,
): UserActivity[] {
    if (!canSeeActivity(privacy, viewer, now)) return [];
    return activities
        .filter((activity) => isKindShared(privacy, activity.kind))
        .map((activity) => {
            let shared: UserActivity = activity;
            if (!privacy.showDetails) {
                shared = {
                    id: activity.id,
                    kind: activity.kind,
                    name: activity.name,
                    startedAt: activity.startedAt,
                    origin: activity.origin,
                    game: activity.game,
                    updatedAt: activity.updatedAt,
                    expiresAt: activity.expiresAt,
                };
            }
            const join = activity.join;
            if (!join || !privacy.showDetails) return shared;
            if (!privacy.allowAskToJoin && join.kind === "ask") return { ...shared, join: undefined };
            // A game link is only offered to friends who may skip asking; everyone else asks first. A voice channel
            // stays joinable: the room's own permissions already decide who may enter it.
            if (join.kind === "url" && !(viewer.relation === "friend" && privacy.friendsJoinWithoutAsking)) {
                return { ...shared, join: privacy.allowAskToJoin ? { kind: "ask" } : undefined };
            }
            return shared;
        });
}
