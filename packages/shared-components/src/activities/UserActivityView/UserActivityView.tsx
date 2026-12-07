/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, type ReactNode, useState } from "react";
import { Button, IconButton, Menu, MenuItem, Text } from "@vector-im/compound-web";
import OverflowHorizontalIcon from "@vector-im/compound-design-tokens/assets/web/icons/overflow-horizontal";
import UserAddSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/user-add-solid";
import RestartIcon from "@vector-im/compound-design-tokens/assets/web/icons/restart";
import ChartIcon from "@vector-im/compound-design-tokens/assets/web/icons/chart";
import TimeIcon from "@vector-im/compound-design-tokens/assets/web/icons/time";
import FavouriteSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/favourite-solid";
import HeadphonesSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/headphones-solid";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import {
    ActivityArt,
    ActivityCard,
    ActivityKindIcon,
    formatActivityAgo,
    formatActivityGap,
    useActivityNow,
    type ActivityCardData,
    type ActivityCardKind,
} from "../ActivityCard";
import { GameCover } from "../ProfileGamesView/ProfileGamesView";
import styles from "./UserActivityView.module.css";

/** Something notable about a past activity. */
export type RecentActivityBadgeData =
    | { kind: "new-player" }
    | { kind: "returning"; lastPlayedAt: number }
    | { kind: "streak"; days: number }
    | { kind: "marathon"; hours: number }
    | { kind: "tracks-this-week"; count: number }
    | { kind: "most-played"; hours: number };

/** One game or app in recent activity. */
export interface RecentActivityItem {
    id: string;
    kind: ActivityCardKind;
    name: string;
    /** A second line, such as the artist of a track. */
    detail?: string;
    imageUrl?: string;
    platformLabel?: string;
    /** When it was last seen, in milliseconds since the epoch. */
    lastSeenAt: number;
    badges: RecentActivityBadgeData[];
}

/** One game from the person's profile, in the popout's game strip. */
export interface GameCollectionItem {
    id: string;
    name: string;
    /** Square icon. */
    imageUrl?: string;
    /** Portrait cover art. */
    coverUrl?: string;
    /** The person is playing it right now. */
    playing?: boolean;
}

/** How many collection icons the popout shows before "+N", as Discord does. */
const POPOUT_COLLECTION = 4;

/** Everything the activity part of a profile shows. */
export interface UserActivityViewSnapshot {
    /** The profile is the viewer's own. */
    isMe: boolean;
    /** What the person is doing now. */
    activities: ActivityCardData[];
    /** Recent activity, when the person shares it with the viewer. */
    recent?: RecentActivityItem[];
    /** On the viewer's own profile, who can see their activity, in words. */
    sharingSummary?: string;
    /** On the viewer's own profile, sharing is paused. */
    paused?: boolean;
    /** Favourite games the person picked for their profile. */
    collection?: GameCollectionItem[];
}

/** Actions from the activity part of a profile. */
export interface UserActivityViewActions {
    join(this: void, activityId: string): void;
    askToJoin(this: void, activityId: string): void;
    /** Ask the person, in the same call, to stream the game. */
    askToStream(this: void, activityId: string): void;
    openLink(this: void, url: string): void;
    /** Remove an entry from the viewer's own recent activity. */
    removeRecent(this: void, entryId: string): void;
    /** Clear the viewer's own recent activity. */
    clearRecent(this: void): void;
    /** Report that the viewer's own game was recognised wrongly. */
    reportDetection(this: void, activityId: string): void;
    openPrivacySettings(this: void): void;
}

/** Contract for the activity part of a profile. */
export type UserActivityViewModel = ViewModel<UserActivityViewSnapshot, UserActivityViewActions>;

/** Properties of {@link UserActivityView}. */
export interface UserActivityViewProps {
    vm: UserActivityViewModel;
    /** The popout shows only current activity; the full profile adds recent activity. */
    variant: "popout" | "profile";
    /** Freeze the clock, for screenshots and tests. */
    now?: number;
}

function BadgeIcon({ badge }: { badge: RecentActivityBadgeData }): JSX.Element {
    switch (badge.kind) {
        case "new-player":
            return <UserAddSolidIcon aria-hidden="true" />;
        case "returning":
            return <RestartIcon aria-hidden="true" />;
        case "streak":
            return <ChartIcon aria-hidden="true" />;
        case "marathon":
            return <TimeIcon aria-hidden="true" />;
        case "tracks-this-week":
            return <HeadphonesSolidIcon aria-hidden="true" />;
        case "most-played":
            return <FavouriteSolidIcon aria-hidden="true" />;
    }
}

function RecentRow({ item, now, menu }: { item: RecentActivityItem; now: number; menu?: ReactNode }): JSX.Element {
    const i18n = useI18n();
    const _t = i18n.translate;
    const badgeText = (badge: RecentActivityBadgeData): string => {
        switch (badge.kind) {
            case "new-player":
                return _t("activities|badge|new_player");
            case "returning":
                return _t("activities|badge|returning", { gap: formatActivityGap(i18n, badge.lastPlayedAt, now) });
            case "streak":
                return _t("activities|badge|streak", { count: badge.days });
            case "marathon":
                return _t("activities|badge|marathon", { count: badge.hours });
            case "tracks-this-week":
                return _t("activities|badge|tracks_this_week", { count: badge.count });
            case "most-played":
                return _t("activities|badge|most_played", { count: badge.hours });
        }
    };
    return (
        <li className={styles.recent}>
            <ActivityArt activity={item} size="sm" />
            <div className={styles.recentText}>
                <Text as="p" size="sm" weight="semibold" className={styles.ellipsis} title={item.name}>
                    {item.name}
                </Text>
                {item.detail && (
                    <Text as="p" size="xs" className={styles.recentDetail} title={item.detail}>
                        {item.detail}
                    </Text>
                )}
                <Text as="p" size="xs" className={styles.meta}>
                    <span className={styles.metaItem}>
                        <ActivityKindIcon kind={item.kind} />
                        <time dateTime={new Date(item.lastSeenAt).toISOString()}>
                            {formatActivityAgo(i18n, item.lastSeenAt, now)}
                        </time>
                    </span>
                    {item.platformLabel && <span className={styles.metaItem}>{item.platformLabel}</span>}
                    {item.badges.map((badge) => (
                        <span key={badge.kind} className={styles.metaItem} data-badge={badge.kind}>
                            <BadgeIcon badge={badge} />
                            {badgeText(badge)}
                        </span>
                    ))}
                </Text>
            </div>
            {menu}
        </li>
    );
}

function RecentMenu({ onRemove }: { onRemove: () => void }): JSX.Element {
    const { translate: _t } = useI18n();
    const [open, setOpen] = useState(false);
    return (
        <Menu
            open={open}
            onOpenChange={setOpen}
            title={_t("activities|more")}
            showTitle={false}
            align="end"
            trigger={
                <IconButton className={styles.recentMore} size="24px" tooltip={_t("activities|more")}>
                    <OverflowHorizontalIcon />
                </IconButton>
            }
        >
            <MenuItem kind="critical" label={_t("activities|remove_from_history")} onSelect={onRemove} />
        </Menu>
    );
}

/** The games on the person's profile, as a strip of covers in the popout; the full profile shows them on its board. */
function GameCollection({ items }: { items: GameCollectionItem[] }): JSX.Element {
    const { translate: _t } = useI18n();
    const shown = items.slice(0, POPOUT_COLLECTION);
    const more = items.length - shown.length;
    return (
        <section className={styles.collection} aria-label={_t("activities|collection|heading")}>
            <Text as="h3" size="xs" weight="semibold" className={styles.collectionHeading}>
                {_t("activities|collection|heading")}
            </Text>
            <ul className={styles.collectionList}>
                {shown.map((item) => (
                    <li
                        key={item.id}
                        title={item.playing ? _t("activities|collection|playing", { name: item.name }) : item.name}
                    >
                        <GameCover
                            game={{
                                name: item.name,
                                coverUrl: item.coverUrl,
                                iconUrl: item.imageUrl,
                                playing: item.playing,
                            }}
                            size="sm"
                        />
                    </li>
                ))}
                {more > 0 && (
                    <li
                        className={styles.collectionMore}
                        aria-label={_t("activities|collection|more", { count: more })}
                    >
                        +{more}
                    </li>
                )}
            </ul>
        </section>
    );
}

/**
 * What a person is doing now and, on the full profile, what they did recently, like Discord's profile "Activity"
 * tab. Renders nothing when there is nothing to show, so the profile can show its own empty state.
 *
 * @example
 * ```tsx
 * <UserActivityView vm={userActivityViewModel} variant="popout" />
 * ```
 */
export function UserActivityView({ vm, variant, now: frozen }: UserActivityViewProps): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { isMe, activities, recent, sharingSummary, paused, collection } = useViewModel(vm);
    const showRecent = variant === "profile" && recent !== undefined && (recent.length > 0 || isMe);
    const now = useActivityNow(false, frozen);
    // The full profile shows these games on its board instead.
    const showCollection = variant === "popout" && !!collection?.length;
    if (!activities.length && !showRecent && !showCollection) return null;

    const ownMenu = (activity: ActivityCardData): { id: string; label: string; onSelect: () => void }[] =>
        isMe
            ? [
                  ...(activity.kind === "playing"
                      ? [
                            {
                                id: "report",
                                label: _t("activities|report_detection"),
                                onSelect: () => vm.reportDetection(activity.id),
                            },
                        ]
                      : []),
                  { id: "privacy", label: _t("activities|privacy_settings"), onSelect: vm.openPrivacySettings },
              ]
            : [];

    return (
        <div className={styles.root} data-variant={variant}>
            {showCollection && <GameCollection items={collection} />}
            {activities.map((activity) => (
                <ActivityCard
                    key={activity.id}
                    activity={activity}
                    onJoin={vm.join}
                    onAskToJoin={vm.askToJoin}
                    onAskToStream={vm.askToStream}
                    onOpenLink={vm.openLink}
                    menu={ownMenu(activity)}
                    now={frozen}
                />
            ))}
            {isMe && sharingSummary && (activities.length > 0 || variant === "profile") && (
                <button type="button" className={styles.summary} onClick={vm.openPrivacySettings}>
                    {paused ? _t("activities|paused_summary") : sharingSummary}
                </button>
            )}
            {showRecent && (
                <section className={styles.recentSection} aria-label={_t("activities|recent_activity")}>
                    <div className={styles.recentHeader}>
                        <Text as="h3" size="sm" weight="semibold" className={styles.recentHeading}>
                            {_t("activities|recent_activity")}
                        </Text>
                        {isMe && !!recent?.length && (
                            <Button size="md" kind="tertiary" onClick={vm.clearRecent}>
                                {_t("activities|clear_history")}
                            </Button>
                        )}
                    </div>
                    {isMe && (
                        <Text as="p" size="xs" className={styles.recentIntro}>
                            {_t("activities|recent_intro")}
                        </Text>
                    )}
                    {recent?.length ? (
                        <ul className={styles.recentList}>
                            {recent.map((item) => (
                                <RecentRow
                                    key={item.id}
                                    item={item}
                                    now={now}
                                    menu={isMe ? <RecentMenu onRemove={() => vm.removeRecent(item.id)} /> : undefined}
                                />
                            ))}
                        </ul>
                    ) : (
                        <Text as="p" size="sm" className={styles.recentIntro}>
                            {_t("activities|recent_empty")}
                        </Text>
                    )}
                </section>
            )}
        </div>
    );
}
