/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useId, useState } from "react";
import { Avatar, IconButton, Menu, MenuItem, Text } from "@vector-im/compound-web";
import ChevronDownIcon from "@vector-im/compound-design-tokens/assets/web/icons/chevron-down";
import ChevronRightIcon from "@vector-im/compound-design-tokens/assets/web/icons/chevron-right";
import SettingsIcon from "@vector-im/compound-design-tokens/assets/web/icons/settings";
import classNames from "classnames";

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
import styles from "./MemberListActivityView.module.css";

/** Someone in an activity group. */
export interface ActivityGroupPerson {
    userId: string;
    name: string;
    avatarUrl?: string;
    /** When they started, in milliseconds since the epoch. */
    startedAt?: number;
}

/** People doing the same thing, such as everyone playing one game. */
export interface ActivityGroupData {
    /** Stable for the group, such as the kind and game name. */
    id: string;
    kind: ActivityCardKind;
    name: string;
    imageUrl?: string;
    /** Longest-running first. */
    people: ActivityGroupPerson[];
}

/** Everything the member list's activity section shows. */
export interface MemberListActivityViewSnapshot {
    /** Biggest groups first. */
    groups: ActivityGroupData[];
    /** How many people are doing something. */
    peopleCount: number;
    /** Only the first few groups are shown. */
    collapsed: boolean;
    /** The viewer hid the section here, or in every Space. */
    hidden: false | "here" | "everywhere";
}

/** Actions from the member list's activity section. */
export interface MemberListActivityViewActions {
    toggleCollapsed(this: void): void;
    openProfile(this: void, userId: string): void;
    hideHere(this: void): void;
    hideEverywhere(this: void): void;
    show(this: void): void;
    openPrivacySettings(this: void): void;
}

/** Contract for the member list's activity section. */
export type MemberListActivityViewModel = ViewModel<MemberListActivityViewSnapshot, MemberListActivityViewActions>;

/** Groups shown while the section is collapsed, like Discord's three cards. */
export const COLLAPSED_GROUPS = 3;
/** Groups shown at most, so the section stays small in any Space. */
export const EXPANDED_GROUPS = 12;
/** Faces shown on a group before it only counts. */
const MAX_FACES = 4;

function Faces({ people }: { people: ActivityGroupPerson[] }): JSX.Element {
    const shown = people.slice(0, MAX_FACES);
    const extra = people.length - shown.length;
    return (
        <span className={styles.faces} aria-hidden="true">
            {shown.map((person) => (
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
            {extra > 0 && <span className={styles.extra}>+{extra}</span>}
        </span>
    );
}

function PersonRow({
    person,
    kind,
    detail,
    now,
    onOpen,
}: {
    person: ActivityGroupPerson;
    kind: ActivityCardKind;
    detail?: string;
    now: number;
    onOpen: () => void;
}): JSX.Element {
    return (
        <button type="button" className={styles.person} onClick={onOpen}>
            <Avatar id={person.userId} name={person.name} src={person.avatarUrl} size="24px" type="round" />
            <span className={styles.personText}>
                <span className={styles.personName}>{person.name}</span>
                <span className={styles.personDetail}>
                    <ActivityKindIcon kind={kind} />
                    {detail && <span className={styles.ellipsis}>{detail}</span>}
                    {person.startedAt !== undefined && (
                        <time dateTime={new Date(person.startedAt).toISOString()}>
                            {formatActivityClock(now - person.startedAt)}
                        </time>
                    )}
                </span>
            </span>
        </button>
    );
}

/**
 * The "Activity" section at the top of the member list. People doing the same thing share one row, so the section
 * stays a few rows tall however large the Space is, instead of disappearing like Discord's above 10,000 members.
 *
 * @example
 * ```tsx
 * <MemberListActivityView vm={memberListActivityViewModel} />
 * ```
 */
export function MemberListActivityView({
    vm,
    now: frozen,
}: {
    vm: MemberListActivityViewModel;
    /** Freeze the clock, for screenshots and tests. */
    now?: number;
}): JSX.Element | null {
    const { translate: _t } = useI18n();
    const sentence = useActivitySentence();
    const { groups, peopleCount, collapsed, hidden } = useViewModel(vm);
    const [openGroup, setOpenGroup] = useState<string>();
    const [menuOpen, setMenuOpen] = useState(false);
    const [about, setAbout] = useState(false);
    const now = useActivityNow(groups.length > 0 && !hidden, frozen);
    const headingId = useId();
    if (!groups.length) return null;

    const title = _t("activities|member_list|title", { count: peopleCount });
    if (hidden) {
        return (
            <section className={styles.root} aria-label={_t("activities|member_list|title_label")}>
                <div className={styles.hidden}>
                    <Text as="span" size="xs" weight="semibold">
                        {hidden === "here"
                            ? _t("activities|member_list|hidden_here")
                            : _t("activities|member_list|hidden_everywhere")}
                    </Text>
                    <button type="button" className={styles.link} onClick={vm.show}>
                        {_t("activities|member_list|show")}
                    </button>
                </div>
            </section>
        );
    }

    const shown = groups.slice(0, collapsed ? COLLAPSED_GROUPS : EXPANDED_GROUPS);
    const remaining = groups.length - shown.length;
    return (
        <section className={styles.root} aria-labelledby={headingId}>
            <div className={styles.header}>
                <button
                    type="button"
                    className={styles.toggle}
                    aria-expanded={!collapsed}
                    onClick={vm.toggleCollapsed}
                    disabled={groups.length <= COLLAPSED_GROUPS}
                >
                    <Text as="h2" id={headingId} className={styles.title}>
                        {title}
                    </Text>
                    {groups.length > COLLAPSED_GROUPS &&
                        (collapsed ? <ChevronRightIcon aria-hidden="true" /> : <ChevronDownIcon aria-hidden="true" />)}
                </button>
                <Menu
                    open={menuOpen}
                    onOpenChange={setMenuOpen}
                    title={_t("activities|member_list|settings")}
                    showTitle={false}
                    align="end"
                    trigger={
                        <IconButton
                            className={styles.settings}
                            size="20px"
                            tooltip={_t("activities|member_list|settings")}
                        >
                            <SettingsIcon />
                        </IconButton>
                    }
                >
                    <MenuItem label={_t("activities|member_list|about")} onSelect={() => setAbout((on) => !on)} />
                    <MenuItem label={_t("activities|member_list|hide_here")} onSelect={vm.hideHere} />
                    <MenuItem label={_t("activities|member_list|hide_everywhere")} onSelect={vm.hideEverywhere} />
                    <MenuItem label={_t("activities|privacy_settings")} onSelect={vm.openPrivacySettings} />
                </Menu>
            </div>
            {about && (
                <Text as="p" size="xs" className={styles.about}>
                    {_t("activities|member_list|about_text")}
                </Text>
            )}
            <ul className={styles.groups}>
                {shown.map((group) => {
                    const single = group.people.length === 1 ? group.people[0] : undefined;
                    const open = openGroup === group.id;
                    return (
                        <li key={group.id} className={styles.group}>
                            {single ? (
                                <button
                                    type="button"
                                    className={styles.groupButton}
                                    onClick={() => vm.openProfile(single.userId)}
                                    aria-label={`${single.name}: ${sentence(group)}`}
                                >
                                    <span className={styles.groupText}>
                                        <span className={styles.groupPerson}>
                                            <Avatar
                                                id={single.userId}
                                                name={single.name}
                                                src={single.avatarUrl}
                                                size="16px"
                                                type="round"
                                            />
                                            <span className={styles.ellipsis}>{single.name}</span>
                                        </span>
                                        <span className={classNames(styles.groupName, styles.ellipsis)}>
                                            {group.name}
                                        </span>
                                        <span className={styles.groupMeta}>
                                            <ActivityKindIcon kind={group.kind} />
                                            {single.startedAt !== undefined && (
                                                <time dateTime={new Date(single.startedAt).toISOString()}>
                                                    {formatActivityClock(now - single.startedAt)}
                                                </time>
                                            )}
                                        </span>
                                    </span>
                                    <ActivityArt activity={group} size="sm" />
                                </button>
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        className={styles.groupButton}
                                        aria-expanded={open}
                                        onClick={() => setOpenGroup(open ? undefined : group.id)}
                                    >
                                        <span className={styles.groupText}>
                                            <span className={classNames(styles.groupName, styles.ellipsis)}>
                                                {group.name}
                                            </span>
                                            <span className={styles.groupMeta}>
                                                <ActivityKindIcon kind={group.kind} />
                                                {_t("activities|member_list|people_doing", {
                                                    count: group.people.length,
                                                })}
                                            </span>
                                            <Faces people={group.people} />
                                        </span>
                                        <ActivityArt activity={group} size="sm" />
                                    </button>
                                    {open && (
                                        <div className={styles.people}>
                                            {group.people.map((person) => (
                                                <PersonRow
                                                    key={person.userId}
                                                    person={person}
                                                    kind={group.kind}
                                                    now={now}
                                                    onOpen={() => vm.openProfile(person.userId)}
                                                />
                                            ))}
                                        </div>
                                    )}
                                </>
                            )}
                        </li>
                    );
                })}
            </ul>
            {!collapsed && remaining > 0 && (
                <Text as="p" size="xs" className={styles.about}>
                    {_t("activities|member_list|more_groups", { count: remaining })}
                </Text>
            )}
        </section>
    );
}
