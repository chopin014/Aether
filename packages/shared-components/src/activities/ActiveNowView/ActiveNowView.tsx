/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { Avatar, Button, IconButton, Menu, MenuItem, Text } from "@vector-im/compound-web";
import OverflowHorizontalIcon from "@vector-im/compound-design-tokens/assets/web/icons/overflow-horizontal";
import VolumeOnSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/volume-on-solid";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import {
    ActivityArt,
    ActivityKindIcon,
    formatActivityClock,
    useActivityNow,
    type ActivityCardKind,
} from "../ActivityCard";
import { useActivitySentence } from "../ActivityStatusLine";
import styles from "./ActiveNowView.module.css";

/** A friend on an Active Now card. */
export interface ActiveNowPerson {
    userId: string;
    name: string;
    avatarUrl?: string;
}

/** Friends doing something together, or one friend doing something. */
export interface ActiveNowCardData {
    id: string;
    /** Everyone on the card, the one who started first first. */
    people: ActiveNowPerson[];
    /** The game or app, when they are doing one. */
    activity?: {
        kind: ActivityCardKind;
        name: string;
        details?: string;
        imageUrl?: string;
        startedAt?: number;
    };
    /** The voice channel, when they are in one. */
    voice?: {
        roomId: string;
        channelName: string;
        spaceName?: string;
        /** Everyone in the channel, friends or not. */
        count: number;
    };
}

/** Everything Active Now shows. */
export interface ActiveNowViewSnapshot {
    cards: ActiveNowCardData[];
}

/** Actions from Active Now. */
export interface ActiveNowViewActions {
    openProfile(this: void, userId: string): void;
    openConversation(this: void, userId: string): void;
    joinVoice(this: void, roomId: string): void;
    /** Stop showing this friend in Active Now, on this device. */
    hidePerson(this: void, userId: string): void;
}

/** Contract for Active Now. */
export type ActiveNowViewModel = ViewModel<ActiveNowViewSnapshot, ActiveNowViewActions>;

function CardMenu({ person, vm }: { person: ActiveNowPerson; vm: ActiveNowViewModel }): JSX.Element {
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
                <IconButton className={styles.more} size="24px" tooltip={_t("activities|more")}>
                    <OverflowHorizontalIcon />
                </IconButton>
            }
        >
            <MenuItem label={_t("activities|active_now|message")} onSelect={() => vm.openConversation(person.userId)} />
            <MenuItem
                kind="critical"
                label={_t("activities|active_now|hide", { name: person.name })}
                onSelect={() => vm.hidePerson(person.userId)}
            />
        </Menu>
    );
}

/**
 * The Home page's right column: friends who are in voice, playing or listening, grouped when they are together, in
 * a plain order (bigger groups, then voice, then games) rather than a ranked feed.
 *
 * @example
 * ```tsx
 * <ActiveNowView vm={activeNowViewModel} />
 * ```
 */
export function ActiveNowView({
    vm,
    now: frozen,
}: {
    vm: ActiveNowViewModel;
    /** Freeze the clock, for screenshots and tests. */
    now?: number;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const sentence = useActivitySentence();
    const { cards } = useViewModel(vm);
    const now = useActivityNow(
        cards.some((card) => card.activity?.startedAt !== undefined),
        frozen,
    );

    if (!cards.length) {
        return (
            <div className={styles.quiet}>
                <Text weight="semibold">{_t("activities|active_now|quiet_title")}</Text>
                <Text size="sm">{_t("activities|active_now|quiet_description")}</Text>
            </div>
        );
    }

    return (
        <ul className={styles.cards}>
            {cards.map((card) => {
                const [first, ...others] = card.people;
                const title = others.length
                    ? _t("activities|active_now|and_others", { name: first.name, count: others.length })
                    : first.name;
                const subtitle = card.activity
                    ? sentence(card.activity)
                    : card.voice
                      ? _t("activities|sentence|voice", { name: card.voice.channelName })
                      : undefined;
                return (
                    <li key={card.id} className={styles.card}>
                        <div className={styles.top}>
                            <button
                                type="button"
                                className={styles.identity}
                                onClick={() => vm.openProfile(first.userId)}
                            >
                                <Avatar
                                    id={first.userId}
                                    name={first.name}
                                    src={first.avatarUrl}
                                    size="32px"
                                    type="round"
                                />
                                <span className={styles.names}>
                                    <Text as="span" size="sm" weight="semibold" className={styles.ellipsis}>
                                        {title}
                                    </Text>
                                    {subtitle && (
                                        <Text as="span" size="xs" className={styles.subtitle}>
                                            {subtitle}
                                        </Text>
                                    )}
                                </span>
                            </button>
                            <CardMenu person={first} vm={vm} />
                        </div>
                        {card.activity && (
                            <div className={styles.inner}>
                                <ActivityArt activity={card.activity} size="sm" />
                                <span className={styles.innerText}>
                                    <Text as="span" size="sm" weight="semibold" className={styles.ellipsis}>
                                        {card.activity.name}
                                    </Text>
                                    {card.activity.details && (
                                        <Text as="span" size="xs" className={styles.subtitle}>
                                            {card.activity.details}
                                        </Text>
                                    )}
                                    {card.activity.startedAt !== undefined && (
                                        <Text as="span" size="xs" className={styles.clock}>
                                            <ActivityKindIcon kind={card.activity.kind} />
                                            {formatActivityClock(now - card.activity.startedAt)}
                                        </Text>
                                    )}
                                </span>
                                {others.length > 0 && (
                                    <span className={styles.faces} aria-hidden="true">
                                        {card.people.slice(0, 4).map((person) => (
                                            <Avatar
                                                key={person.userId}
                                                id={person.userId}
                                                name={person.name}
                                                src={person.avatarUrl}
                                                size="20px"
                                                type="round"
                                                className={styles.face}
                                            />
                                        ))}
                                    </span>
                                )}
                            </div>
                        )}
                        {card.voice && (
                            <div className={styles.inner}>
                                <span className={styles.voiceIcon} aria-hidden="true">
                                    <VolumeOnSolidIcon />
                                </span>
                                <span className={styles.innerText}>
                                    <Text as="span" size="sm" weight="semibold" className={styles.ellipsis}>
                                        {card.voice.channelName}
                                    </Text>
                                    <Text as="span" size="xs" className={styles.subtitle}>
                                        {card.voice.spaceName
                                            ? _t("activities|active_now|in_space", { space: card.voice.spaceName })
                                            : _t("activities|active_now|people_in_voice", { count: card.voice.count })}
                                    </Text>
                                </span>
                                <Button size="md" kind="secondary" onClick={() => vm.joinVoice(card.voice!.roomId)}>
                                    {_t("activities|join_voice")}
                                </Button>
                            </div>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
