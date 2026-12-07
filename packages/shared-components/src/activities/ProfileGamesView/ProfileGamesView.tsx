/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { Text } from "@vector-im/compound-web";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { PROFILE_GAME_TAG_LABELS, type ProfileGameTag, profileGameTagGroup } from "./profileGameTags";
import styles from "./ProfileGamesView.module.css";

/** A game shown on someone's profile. */
export interface ProfileGameCard {
    /** Stable key within its list. */
    key: string;
    name: string;
    /** Portrait cover art (an HTTP URL already resolved from mxc). */
    coverUrl?: string;
    /** Square icon, used when there is no cover. */
    iconUrl?: string;
    /** The person is playing it right now. */
    playing?: boolean;
    /** The viewer has the same game in the same list on their own profile. */
    inCommon?: boolean;
    /** Why they show it, in their words (favourite game and games in rotation only). */
    comment?: string;
    tags?: ProfileGameTag[];
}

/** The game widgets on a profile's board. Empty lists and an unset favourite are not shown. */
export interface ProfileGamesViewSnapshot {
    favourite?: ProfileGameCard;
    /** Games they play these days. */
    rotation: ProfileGameCard[];
    /** Games they like. */
    liked: ProfileGameCard[];
    /** Games they would like to play. */
    wantToPlay: ProfileGameCard[];
}

export type ProfileGamesViewModel = ViewModel<ProfileGamesViewSnapshot>;

/** Whether a profile has any game widget to show. */
export function hasProfileGames(snapshot: ProfileGamesViewSnapshot): boolean {
    return (
        !!snapshot.favourite || !!snapshot.rotation.length || !!snapshot.liked.length || !!snapshot.wantToPlay.length
    );
}

/** Games in rotation shown before "Show more". */
const ROTATION_COLLAPSED = 2;
/** Covers shown in a grid before "Show more": two rows. */
const GRID_COLLAPSED = 8;

function TagIcon({ tag }: { tag: ProfileGameTag }): JSX.Element {
    const group = profileGameTagGroup(tag).id;
    const down = tag === "kind_of_hate_it" || tag === "rage_quitting";
    // Small line drawings: a ribbon for skill, a thumb for ratings, two people for what they are looking for.
    if (group === "skill") {
        return (
            <svg viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M5.5 9.2 4.5 15 8 13.2l3.5 1.8-1-5.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
        );
    }
    if (group === "rating") {
        return (
            <svg viewBox="0 0 16 16" aria-hidden="true" style={down ? { transform: "scaleY(-1)" } : undefined}>
                <path
                    d="M2 7h2.5v7H2zM6 14h5.6a1.5 1.5 0 0 0 1.5-1.2l.8-4A1.5 1.5 0 0 0 12.4 7H9.5l.5-2.8A1.3 1.3 0 0 0 7.6 3.5L6 7z"
                    fill="currentColor"
                />
            </svg>
        );
    }
    return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="5.5" cy="5" r="2.5" fill="currentColor" />
            <circle cx="11.5" cy="5.5" r="2" fill="currentColor" />
            <path d="M1 14c0-3 2-4.5 4.5-4.5S10 11 10 14zM10.8 9.6c2.4 0 4.2 1.3 4.2 4.4h-3.6" fill="currentColor" />
        </svg>
    );
}

/** A solid opening quote mark, which reads clearly at text size where Compound's quote icon does not. */
function QuoteMark(): JSX.Element {
    const mark = "M1.5 10.5C1.5 7 3 4.6 5.6 3.4l.7 1.2C4.8 5.5 4 6.6 3.8 7.6A3 3 0 1 1 1.5 10.5Z";
    return (
        <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d={mark} fill="currentColor" />
            <path d={mark} fill="currentColor" transform="translate(8 0)" />
        </svg>
    );
}

/** A game's tags as small chips. */
export function GameTagChips({ tags }: { tags: readonly ProfileGameTag[] }): JSX.Element | null {
    const { translate: _t } = useI18n();
    if (!tags.length) return null;
    return (
        <ul className={styles.tags}>
            {tags.map((tag) => (
                <li key={tag} className={styles.tag}>
                    <TagIcon tag={tag} />
                    {_t(PROFILE_GAME_TAG_LABELS[tag])}
                </li>
            ))}
        </ul>
    );
}

/**
 * A game's portrait cover, or its icon on a plain tile when there is no cover art. The tile also shows the name when
 * nothing next to it does (`named`).
 */
export function GameCover({
    game,
    size,
    named = false,
}: {
    game: Pick<ProfileGameCard, "name" | "coverUrl" | "iconUrl" | "playing">;
    size: "lg" | "md" | "sm";
    named?: boolean;
}): JSX.Element {
    const [failed, setFailed] = useState(false);
    return (
        <span className={styles.cover} data-size={size} data-playing={game.playing || undefined}>
            {game.coverUrl && !failed ? (
                <img src={game.coverUrl} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />
            ) : (
                <span className={styles.coverFallback}>
                    {game.iconUrl ? (
                        <img src={game.iconUrl} alt="" className={styles.coverIcon} draggable={false} />
                    ) : (
                        <span className={styles.coverInitial} aria-hidden="true">
                            {[...game.name.trim()][0]?.toUpperCase()}
                        </span>
                    )}
                    {named && <span className={styles.coverName}>{game.name}</span>}
                </span>
            )}
        </span>
    );
}

/** A small label over a cover: playing right now, or also on the viewer's own list. */
function CoverBadge({ game, inCommonLabel }: { game: ProfileGameCard; inCommonLabel: string }): JSX.Element | null {
    const { translate: _t } = useI18n();
    if (game.playing) return <span className={styles.badge}>{_t("activities|widgets|playing")}</span>;
    if (game.inCommon)
        return (
            <span className={styles.badge} data-kind="common" title={inCommonLabel}>
                {_t("activities|widgets|in_common_short")}
            </span>
        );
    return null;
}

/** A game with its cover, name, comment and tags: the favourite game, or one in rotation. */
function GameDetails({
    game,
    size,
    inCommonLabel,
}: {
    game: ProfileGameCard;
    size: "lg" | "md";
    inCommonLabel: string;
}): JSX.Element {
    return (
        <div className={styles.details}>
            <span className={styles.coverWrap}>
                <GameCover game={game} size={size} />
                <CoverBadge game={game} inCommonLabel={inCommonLabel} />
            </span>
            <span className={styles.detailsText}>
                <Text as="span" size={size === "lg" ? "lg" : "md"} weight="semibold" className={styles.gameName}>
                    {game.name}
                </Text>
                {game.comment && (
                    <Text as="span" size="sm" className={styles.comment}>
                        <QuoteMark />
                        <span>{game.comment}</span>
                    </Text>
                )}
                {game.tags && <GameTagChips tags={game.tags} />}
            </span>
        </div>
    );
}

function ShowMore({
    hidden,
    expanded,
    onToggle,
}: {
    hidden: number;
    expanded: boolean;
    onToggle: () => void;
}): JSX.Element | null {
    const { translate: _t } = useI18n();
    if (!hidden && !expanded) return null;
    return (
        <button type="button" className={styles.more} aria-expanded={expanded} onClick={onToggle}>
            {expanded ? _t("activities|widgets|show_less") : _t("activities|widgets|show_more", { count: hidden })}
        </button>
    );
}

function Widget({ title, children }: { title: string; children: React.ReactNode }): JSX.Element {
    return (
        <section className={styles.widget} aria-label={title}>
            <Text as="h3" size="md" weight="semibold" className={styles.widgetTitle}>
                {title}
            </Text>
            {children}
        </section>
    );
}

function CoverGrid({ games, inCommonLabel }: { games: ProfileGameCard[]; inCommonLabel: string }): JSX.Element {
    const { translate: _t } = useI18n();
    const [expanded, setExpanded] = useState(false);
    const shown = expanded ? games : games.slice(0, GRID_COLLAPSED);
    return (
        <>
            <ul className={styles.grid}>
                {shown.map((game) => (
                    <li
                        key={game.key}
                        className={styles.gridItem}
                        title={game.playing ? _t("activities|collection|playing", { name: game.name }) : game.name}
                    >
                        <span className={styles.coverWrap}>
                            <GameCover game={game} size="md" named />
                            <CoverBadge game={game} inCommonLabel={inCommonLabel} />
                        </span>
                        <span className={styles.visuallyHidden}>{game.name}</span>
                    </li>
                ))}
            </ul>
            <ShowMore
                hidden={games.length - shown.length}
                expanded={expanded}
                onToggle={() => setExpanded(!expanded)}
            />
        </>
    );
}

function Rotation({ games, inCommonLabel }: { games: ProfileGameCard[]; inCommonLabel: string }): JSX.Element {
    const [expanded, setExpanded] = useState(false);
    const shown = expanded ? games : games.slice(0, ROTATION_COLLAPSED);
    return (
        <>
            <ul className={styles.rotation}>
                {shown.map((game) => (
                    <li key={game.key}>
                        <GameDetails game={game} size="md" inCommonLabel={inCommonLabel} />
                    </li>
                ))}
            </ul>
            <ShowMore
                hidden={games.length - shown.length}
                expanded={expanded}
                onToggle={() => setExpanded(!expanded)}
            />
        </>
    );
}

/**
 * The games someone shows on their profile board, as Discord's profile widgets: a favourite game with a comment and
 * tags, games in rotation, games they like and games they want to play, with cover art. Games the viewer shares are
 * marked, and the one being played right now stands out.
 */
export function ProfileGamesView({ vm }: { vm: ProfileGamesViewModel }): JSX.Element | null {
    const { translate: _t } = useI18n();
    const snapshot = useViewModel(vm);
    if (!hasProfileGames(snapshot)) return null;
    const { favourite, rotation, liked, wantToPlay } = snapshot;
    return (
        <div className={styles.widgets}>
            {favourite && (
                <Widget title={_t("activities|widgets|favourite")}>
                    <GameDetails
                        game={favourite}
                        size="lg"
                        inCommonLabel={_t("activities|widgets|in_common_favourite")}
                    />
                </Widget>
            )}
            {rotation.length > 0 && (
                <Widget title={_t("activities|widgets|rotation")}>
                    <Rotation games={rotation} inCommonLabel={_t("activities|widgets|in_common_rotation")} />
                </Widget>
            )}
            {liked.length > 0 && (
                <Widget title={_t("activities|widgets|liked")}>
                    <CoverGrid games={liked} inCommonLabel={_t("activities|widgets|in_common_liked")} />
                </Widget>
            )}
            {wantToPlay.length > 0 && (
                <Widget title={_t("activities|widgets|want_to_play")}>
                    <CoverGrid games={wantToPlay} inCommonLabel={_t("activities|widgets|in_common_want")} />
                </Widget>
            )}
        </div>
    );
}
