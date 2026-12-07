/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useState } from "react";
import { Button, IconButton, Menu, MenuItem, Text } from "@vector-im/compound-web";
import OverflowHorizontalIcon from "@vector-im/compound-design-tokens/assets/web/icons/overflow-horizontal";
import classNames from "classnames";

import { useI18n } from "../../core/i18n/i18nContext";
import { ActivityKindIcon, type ActivityCardKind } from "./ActivityKindIcon";
import { formatActivityClock } from "./activityTime";
import styles from "./ActivityCard.module.css";

/** A link button a game or app added to its activity. */
export interface ActivityCardButton {
    label: string;
    url: string;
}

/** Everything an activity card shows. Times are milliseconds since the epoch. */
export interface ActivityCardData {
    /** Stable while the activity lasts. */
    id: string;
    kind: ActivityCardKind;
    /** Game, app or service name. */
    name: string;
    details?: string;
    state?: string;
    partySize?: number;
    partyMax?: number;
    startedAt?: number;
    /** Media with an end shows how far through it is. */
    endsAt?: number;
    imageUrl?: string;
    imageText?: string;
    /** A small picture over the corner of the main one, such as the app that reports the game. */
    badgeImageUrl?: string;
    badgeText?: string;
    /** Where the game runs from, such as "Proton" or "Steam". */
    platformLabel?: string;
    buttons?: ActivityCardButton[];
    /** The viewer may join directly, or only ask to join. */
    join?: "join" | "ask";
    /** Both are in the same call: the viewer may ask them to stream the game, or just did. */
    stream?: "ask" | "asked";
}

/** An entry in the card's ⋯ menu. */
export interface ActivityCardMenuItem {
    id: string;
    label: string;
    critical?: boolean;
    onSelect: () => void;
}

/** Properties of {@link ActivityCard}. */
export interface ActivityCardProps {
    activity: ActivityCardData;
    /** Join the activity. Shown when `activity.join` is "join". */
    onJoin?: (id: string) => void;
    /** Ask the person to join. Shown when `activity.join` is "ask". */
    onAskToJoin?: (id: string) => void;
    /** Ask the person to stream the game. Shown when `activity.stream` is set. */
    onAskToStream?: (id: string) => void;
    /** Open one of the activity's links. The host decides how to warn about leaving the app. */
    onOpenLink?: (url: string) => void;
    menu?: ActivityCardMenuItem[];
    /** Hide the "Playing" heading, such as inside a list that already says it. */
    hideHeading?: boolean;
    /** Freeze the clock, for screenshots and tests. */
    now?: number;
    className?: string;
}

/** The current time, updated every second while the card shows a running clock. */
export function useActivityNow(running: boolean, frozen?: number): number {
    const [now, setNow] = useState(() => frozen ?? Date.now());
    useEffect(() => {
        if (frozen !== undefined || !running) return;
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(timer);
    }, [running, frozen]);
    return frozen ?? now;
}

/** Heading over a card: "Playing", "Listening to" and so on. */
export function useActivityHeading(): (kind: ActivityCardKind) => string {
    const { translate: _t } = useI18n();
    return (kind) => {
        switch (kind) {
            case "playing":
                return _t("activities|heading|playing");
            case "listening":
                return _t("activities|heading|listening");
            case "watching":
                return _t("activities|heading|watching");
            case "streaming":
                return _t("activities|heading|streaming");
            case "competing":
                return _t("activities|heading|competing");
            case "voice":
                return _t("activities|heading|voice");
        }
    };
}

/** The game's picture, or its kind's icon on a tile when there is none. */
export function ActivityArt({
    activity,
    size = "md",
}: {
    activity: Pick<ActivityCardData, "kind" | "name" | "imageUrl" | "imageText" | "badgeImageUrl" | "badgeText">;
    size?: "sm" | "md";
}): JSX.Element {
    return (
        <span className={classNames(styles.art, size === "sm" && styles.artSmall)}>
            {activity.imageUrl ? (
                <img src={activity.imageUrl} alt={activity.imageText ?? ""} title={activity.imageText} />
            ) : (
                <span className={styles.artFallback} data-kind={activity.kind} aria-hidden="true">
                    <ActivityKindIcon kind={activity.kind} />
                </span>
            )}
            {activity.badgeImageUrl && (
                <img
                    className={styles.artBadge}
                    src={activity.badgeImageUrl}
                    alt={activity.badgeText ?? ""}
                    title={activity.badgeText}
                />
            )}
        </span>
    );
}

/**
 * One thing a person is doing, like Discord's "Playing" card: picture, name, details, how long it has been going,
 * and the ways to join or follow it.
 *
 * @example
 * ```tsx
 * <ActivityCard activity={{ id: "1", kind: "playing", name: "VALORANT", startedAt }} onAskToJoin={ask} />
 * ```
 */
export function ActivityCard({
    activity,
    onJoin,
    onAskToJoin,
    onAskToStream,
    onOpenLink,
    menu,
    hideHeading,
    now: frozen,
    className,
}: ActivityCardProps): JSX.Element {
    const { translate: _t } = useI18n();
    const heading = useActivityHeading();
    const [menuOpen, setMenuOpen] = useState(false);
    const now = useActivityNow(activity.startedAt !== undefined || activity.endsAt !== undefined, frozen);
    const party =
        activity.partySize !== undefined && activity.partySize > 0
            ? activity.partyMax
                ? _t("activities|party_of", { size: activity.partySize, max: activity.partyMax })
                : _t("activities|party", { size: activity.partySize })
            : undefined;
    const state = [activity.state, party && `(${party})`].filter(Boolean).join(" ");
    const hasEnd = activity.endsAt !== undefined && activity.startedAt !== undefined && activity.endsAt > now;
    const progress = hasEnd
        ? Math.min(1, Math.max(0, (now - activity.startedAt!) / (activity.endsAt! - activity.startedAt!)))
        : undefined;

    return (
        <section
            className={classNames(styles.card, className)}
            aria-label={`${heading(activity.kind)} ${activity.name}`}
            data-kind={activity.kind}
        >
            {(!hideHeading || !!menu?.length) && (
                <div className={styles.header}>
                    {!hideHeading && (
                        <Text as="h3" size="xs" weight="semibold" className={styles.heading}>
                            {heading(activity.kind)}
                        </Text>
                    )}
                    {!!menu?.length && (
                        <Menu
                            open={menuOpen}
                            onOpenChange={setMenuOpen}
                            title={_t("activities|more")}
                            showTitle={false}
                            align="end"
                            trigger={
                                <IconButton className={styles.more} size="24px" tooltip={_t("activities|more")}>
                                    <OverflowHorizontalIcon />
                                </IconButton>
                            }
                        >
                            {menu.map((item) => (
                                <MenuItem
                                    key={item.id}
                                    label={item.label}
                                    kind={item.critical ? "critical" : undefined}
                                    onSelect={item.onSelect}
                                />
                            ))}
                        </Menu>
                    )}
                </div>
            )}
            <div className={styles.body}>
                <ActivityArt activity={activity} />
                <div className={styles.text}>
                    <Text as="p" size="sm" weight="semibold" className={styles.name} title={activity.name}>
                        {activity.name}
                    </Text>
                    {activity.details && (
                        <Text as="p" size="xs" className={styles.line} title={activity.details}>
                            {activity.details}
                        </Text>
                    )}
                    {state && (
                        <Text as="p" size="xs" className={styles.line} title={state}>
                            {state}
                        </Text>
                    )}
                    {activity.startedAt !== undefined && progress === undefined && (
                        <Text as="p" size="xs" weight="semibold" className={styles.clock}>
                            <ActivityKindIcon kind={activity.kind} />
                            <time
                                dateTime={new Date(activity.startedAt).toISOString()}
                                aria-label={_t("activities|elapsed", {
                                    time: formatActivityClock(now - activity.startedAt),
                                })}
                            >
                                {formatActivityClock(now - activity.startedAt)}
                            </time>
                            {activity.platformLabel && (
                                <span className={styles.platform}>{activity.platformLabel}</span>
                            )}
                        </Text>
                    )}
                    {activity.startedAt === undefined && activity.platformLabel && (
                        <Text as="p" size="xs" className={styles.clock}>
                            <span className={styles.platform}>{activity.platformLabel}</span>
                        </Text>
                    )}
                </div>
            </div>
            {progress !== undefined && (
                <div className={styles.progress}>
                    <Text as="span" size="xs">
                        {formatActivityClock(now - activity.startedAt!)}
                    </Text>
                    <span
                        className={styles.bar}
                        role="progressbar"
                        aria-label={_t("activities|progress")}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(progress * 100)}
                    >
                        <span style={{ width: `${progress * 100}%` }} />
                    </span>
                    <Text as="span" size="xs">
                        {formatActivityClock(activity.endsAt! - activity.startedAt!)}
                    </Text>
                </div>
            )}
            {(activity.join || !!activity.buttons?.length || (activity.stream && onAskToStream)) && (
                <div className={styles.actions}>
                    {activity.join === "join" && onJoin && (
                        <Button size="md" kind="primary" onClick={() => onJoin(activity.id)}>
                            {activity.kind === "voice" ? _t("activities|join_voice") : _t("activities|join")}
                        </Button>
                    )}
                    {activity.join === "ask" && onAskToJoin && (
                        <Button size="md" kind="primary" onClick={() => onAskToJoin(activity.id)}>
                            {_t("activities|ask_to_join")}
                        </Button>
                    )}
                    {activity.stream && onAskToStream && (
                        <Button
                            size="md"
                            kind="secondary"
                            disabled={activity.stream === "asked"}
                            onClick={() => onAskToStream(activity.id)}
                        >
                            {activity.stream === "asked"
                                ? _t("activities|asked_to_stream")
                                : _t("activities|ask_to_stream")}
                        </Button>
                    )}
                    {activity.buttons?.slice(0, 2).map((button) => (
                        <Button
                            key={button.url + button.label}
                            size="md"
                            kind="secondary"
                            onClick={() => onOpenLink?.(button.url)}
                            disabled={!onOpenLink}
                        >
                            {button.label}
                        </Button>
                    ))}
                </div>
            )}
        </section>
    );
}
