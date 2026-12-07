/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useId, useState } from "react";
import { Avatar, Button, Form, H3, RadioInput, Search, Text, ToggleInput } from "@vector-im/compound-web";
import PauseSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/pause-solid";
import ErrorSolidIcon from "@vector-im/compound-design-tokens/assets/web/icons/error-solid";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { ActivityCard, type ActivityCardData } from "../ActivityCard";
import styles from "./ActivityPrivacyView.module.css";

/** Who may see live activity. */
export type ActivityAudienceChoice = "friends-and-spaces" | "friends" | "nobody";
/** Sharing in Spaces without an override. */
export type SpaceDefaultChoice = "all" | "small" | "none";
/** Who may see recent activity. */
export type HistoryAudienceChoice = "friends" | "same" | "nobody";
/** How long to pause sharing. */
export type PauseChoice = "1h" | "8h" | "tomorrow" | "forever";
/** Whose eyes the preview uses. */
export type PreviewViewer = "friend" | "space" | "other";
/** Kinds of activity that can be shared or not. */
export type SharedKind = "playing" | "listening" | "watching" | "streaming";

/** A Space the person is in, with whether activity is shared there. */
export interface ActivityPrivacySpace {
    id: string;
    name: string;
    avatarUrl?: string;
    memberCount: number;
    shared: boolean;
}

/** Someone the person hid their activity from. */
export interface ActivityHiddenPerson {
    userId: string;
    name: string;
    avatarUrl?: string;
}

/** Everything the activity privacy page shows. */
export interface ActivityPrivacyViewSnapshot {
    sharing: boolean;
    /** The choices could not be saved to the account yet; they apply on this device and saving is retried. */
    saveFailed?: boolean;
    /** While paused, when sharing resumes in words, such as "until 18:30" or "until you resume". */
    pausedUntilLabel?: string;
    audience: ActivityAudienceChoice;
    spaceDefault: SpaceDefaultChoice;
    smallSpaceLimit: number;
    spaces: ActivityPrivacySpace[];
    hiddenPeople: ActivityHiddenPerson[];
    kinds: Record<SharedKind, boolean>;
    showDetails: boolean;
    allowAskToJoin: boolean;
    friendsJoinWithoutAsking: boolean;
    keepHistory: boolean;
    historyAudience: HistoryAudienceChoice;
    /** A changed default is waiting for "apply to the Spaces you're already in?". */
    pendingSpaceDefault?: { value: SpaceDefaultChoice; affected: number };
    preview: {
        viewer: PreviewViewer;
        /** The Space whose member the preview pretends to be. */
        spaceId?: string;
        /** Exactly what that viewer receives; empty means nothing. */
        activities: ActivityCardData[];
        /** The preview uses an example because nothing is going on right now. */
        example: boolean;
    };
}

/** Actions on the activity privacy page. */
export interface ActivityPrivacyViewActions {
    setSharing(this: void, on: boolean): void;
    pause(this: void, choice: PauseChoice): void;
    resume(this: void): void;
    setAudience(this: void, audience: ActivityAudienceChoice): void;
    setSpaceDefault(this: void, value: SpaceDefaultChoice): void;
    /** Answer "apply to the Spaces you're already in?". */
    applySpaceDefault(this: void, apply: boolean): void;
    setSpaceShared(this: void, spaceId: string, shared: boolean): void;
    unhidePerson(this: void, userId: string): void;
    setKind(this: void, kind: SharedKind, on: boolean): void;
    setShowDetails(this: void, on: boolean): void;
    setAllowAskToJoin(this: void, on: boolean): void;
    setFriendsJoinWithoutAsking(this: void, on: boolean): void;
    setKeepHistory(this: void, on: boolean): void;
    setHistoryAudience(this: void, audience: HistoryAudienceChoice): void;
    clearHistory(this: void): void;
    setPreviewViewer(this: void, viewer: PreviewViewer, spaceId?: string): void;
}

/** Contract for the activity privacy page. */
export type ActivityPrivacyViewModel = ViewModel<ActivityPrivacyViewSnapshot, ActivityPrivacyViewActions>;

/** Spaces listed before a search box appears. */
const SPACES_WITHOUT_SEARCH = 8;

function ToggleRow({
    id,
    label,
    description,
    checked,
    disabled,
    onChange,
}: {
    id: string;
    label: string;
    description?: string;
    checked: boolean;
    disabled?: boolean;
    onChange: (on: boolean) => void;
}): JSX.Element {
    return (
        <div className={styles.row}>
            <div className={styles.rowText}>
                <label className={styles.rowLabel} htmlFor={id}>
                    {label}
                </label>
                {description && (
                    <p className={styles.description} id={`${id}-description`}>
                        {description}
                    </p>
                )}
            </div>
            <ToggleInput
                id={id}
                checked={checked}
                disabled={disabled}
                aria-describedby={description ? `${id}-description` : undefined}
                onChange={(event) => onChange(event.target.checked)}
            />
        </div>
    );
}

function RadioRow<T extends string>({
    name,
    value,
    current,
    label,
    description,
    disabled,
    onSelect,
}: {
    name: string;
    value: T;
    current: T;
    label: string;
    description?: string;
    disabled?: boolean;
    onSelect: (value: T) => void;
}): JSX.Element {
    const id = `${name}-${value}`;
    return (
        <label className={styles.radio} htmlFor={id}>
            <RadioInput
                id={id}
                name={name}
                checked={current === value}
                disabled={disabled}
                aria-describedby={description ? `${id}-description` : undefined}
                onChange={() => onSelect(value)}
            />
            <span className={styles.rowText}>
                <span className={styles.rowLabel}>{label}</span>
                {description && (
                    <span className={styles.description} id={`${id}-description`}>
                        {description}
                    </span>
                )}
            </span>
        </label>
    );
}

/**
 * The person's activity sharing choices: one switch for everything, a quick pause, who sees it, per-Space and
 * per-person exceptions, what is shared, joining, recent activity, and a preview of what others actually see.
 *
 * @example
 * ```tsx
 * <ActivityPrivacyView vm={activityPrivacyViewModel} />
 * ```
 */
export function ActivityPrivacyView({
    vm,
    now,
}: {
    vm: ActivityPrivacyViewModel;
    /** Freeze the preview's clock, for screenshots and tests. */
    now?: number;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const snapshot = useViewModel(vm);
    const base = useId();
    const [query, setQuery] = useState("");
    const off = !snapshot.sharing;
    const paused = snapshot.pausedUntilLabel !== undefined;
    const spaces =
        snapshot.spaces.length > SPACES_WITHOUT_SEARCH && query
            ? snapshot.spaces.filter((space) => space.name.toLowerCase().includes(query.toLowerCase()))
            : snapshot.spaces;
    const kindLabels: Record<SharedKind, string> = {
        playing: _t("activities|privacy|kind_playing"),
        listening: _t("activities|privacy|kind_listening"),
        watching: _t("activities|privacy|kind_watching"),
        streaming: _t("activities|privacy|kind_streaming"),
    };
    const pauseChoices: [PauseChoice, string][] = [
        ["1h", _t("activities|privacy|pause_1h")],
        ["8h", _t("activities|privacy|pause_8h")],
        ["tomorrow", _t("activities|privacy|pause_tomorrow")],
        ["forever", _t("activities|privacy|pause_forever")],
    ];
    const previewSpace = snapshot.spaces.find((space) => space.id === snapshot.preview.spaceId) ?? snapshot.spaces[0];

    return (
        <div className={styles.root} data-testid="activityPrivacyPanel">
            {snapshot.saveFailed && (
                <div className={styles.saveFailed} role="alert">
                    <ErrorSolidIcon aria-hidden="true" />
                    <Text as="p" size="sm">
                        {_t("activities|save_failed")}
                    </Text>
                </div>
            )}
            <section className={styles.section}>
                <ToggleRow
                    id={`${base}-sharing`}
                    label={_t("activities|privacy|share")}
                    description={_t("activities|privacy|share_description")}
                    checked={snapshot.sharing}
                    onChange={vm.setSharing}
                />
                {paused ? (
                    <div className={styles.paused} role="status">
                        <PauseSolidIcon aria-hidden="true" />
                        <Text as="span" size="sm" weight="medium">
                            {_t("activities|privacy|paused", { until: snapshot.pausedUntilLabel! })}
                        </Text>
                        <Button size="md" kind="secondary" onClick={vm.resume}>
                            {_t("activities|privacy|resume")}
                        </Button>
                    </div>
                ) : (
                    !off && (
                        <div className={styles.pause} role="group" aria-labelledby={`${base}-pause`}>
                            <Text as="span" size="sm" weight="medium" id={`${base}-pause`}>
                                {_t("activities|privacy|pause")}
                            </Text>
                            <div className={styles.chips}>
                                {pauseChoices.map(([choice, label]) => (
                                    <button
                                        key={choice}
                                        type="button"
                                        className={styles.chip}
                                        onClick={() => vm.pause(choice)}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )
                )}
            </section>

            <section className={styles.section} aria-labelledby={`${base}-audience`}>
                <H3 id={`${base}-audience`} className={styles.heading}>
                    {_t("activities|privacy|audience")}
                </H3>
                <div role="radiogroup" aria-labelledby={`${base}-audience`} className={styles.radios}>
                    <RadioRow
                        name={`${base}-audience`}
                        value="friends-and-spaces"
                        current={snapshot.audience}
                        label={_t("activities|privacy|audience_friends_spaces")}
                        description={_t("activities|privacy|audience_friends_spaces_description")}
                        disabled={off}
                        onSelect={vm.setAudience}
                    />
                    <RadioRow
                        name={`${base}-audience`}
                        value="friends"
                        current={snapshot.audience}
                        label={_t("activities|privacy|audience_friends")}
                        description={_t("activities|privacy|audience_friends_description")}
                        disabled={off}
                        onSelect={vm.setAudience}
                    />
                    <RadioRow
                        name={`${base}-audience`}
                        value="nobody"
                        current={snapshot.audience}
                        label={_t("activities|privacy|audience_nobody")}
                        description={_t("activities|privacy|audience_nobody_description")}
                        disabled={off}
                        onSelect={vm.setAudience}
                    />
                </div>
            </section>

            {snapshot.audience === "friends-and-spaces" && (
                <section className={styles.section} aria-labelledby={`${base}-spaces`}>
                    <H3 id={`${base}-spaces`} className={styles.heading}>
                        {_t("activities|privacy|spaces")}
                    </H3>
                    <div role="radiogroup" aria-labelledby={`${base}-spaces`} className={styles.radios}>
                        <RadioRow
                            name={`${base}-space-default`}
                            value="all"
                            current={snapshot.spaceDefault}
                            label={_t("activities|privacy|space_default_all")}
                            disabled={off}
                            onSelect={vm.setSpaceDefault}
                        />
                        <RadioRow
                            name={`${base}-space-default`}
                            value="small"
                            current={snapshot.spaceDefault}
                            label={_t("activities|privacy|space_default_small", { count: snapshot.smallSpaceLimit })}
                            disabled={off}
                            onSelect={vm.setSpaceDefault}
                        />
                        <RadioRow
                            name={`${base}-space-default`}
                            value="none"
                            current={snapshot.spaceDefault}
                            label={_t("activities|privacy|space_default_none")}
                            disabled={off}
                            onSelect={vm.setSpaceDefault}
                        />
                    </div>
                    {snapshot.pendingSpaceDefault && (
                        <div className={styles.confirm} role="alert">
                            <Text as="p" size="sm">
                                {_t("activities|privacy|apply_default", {
                                    count: snapshot.pendingSpaceDefault.affected,
                                })}
                            </Text>
                            <div className={styles.confirmButtons}>
                                <Button size="md" kind="primary" onClick={() => vm.applySpaceDefault(true)}>
                                    {_t("activities|privacy|apply_default_yes")}
                                </Button>
                                <Button size="md" kind="secondary" onClick={() => vm.applySpaceDefault(false)}>
                                    {_t("activities|privacy|apply_default_no")}
                                </Button>
                            </div>
                        </div>
                    )}
                    {snapshot.spaces.length > SPACES_WITHOUT_SEARCH && (
                        <Form.Root onSubmit={(event) => event.preventDefault()}>
                            <Search
                                name={`${base}-space-search`}
                                placeholder={_t("activities|privacy|search_spaces")}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                            />
                        </Form.Root>
                    )}
                    {snapshot.spaces.length > 0 ? (
                        <ul className={styles.list}>
                            {spaces.map((space) => (
                                <li key={space.id} className={styles.listRow}>
                                    <Avatar
                                        id={space.id}
                                        name={space.name}
                                        src={space.avatarUrl}
                                        size="32px"
                                        type="square"
                                    />
                                    <span className={styles.rowText}>
                                        <label className={styles.rowLabel} htmlFor={`${base}-space-${space.id}`}>
                                            {space.name}
                                        </label>
                                        <span className={styles.description}>
                                            {_t("activities|privacy|members", { count: space.memberCount })}
                                        </span>
                                    </span>
                                    <ToggleInput
                                        id={`${base}-space-${space.id}`}
                                        checked={space.shared}
                                        disabled={off}
                                        onChange={(event) => vm.setSpaceShared(space.id, event.target.checked)}
                                    />
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <Text as="p" size="sm" className={styles.description}>
                            {_t("activities|privacy|no_spaces")}
                        </Text>
                    )}
                </section>
            )}

            <section className={styles.section} aria-labelledby={`${base}-hidden`}>
                <H3 id={`${base}-hidden`} className={styles.heading}>
                    {_t("activities|privacy|hidden_people")}
                </H3>
                {snapshot.hiddenPeople.length ? (
                    <ul className={styles.list}>
                        {snapshot.hiddenPeople.map((person) => (
                            <li key={person.userId} className={styles.listRow}>
                                <Avatar
                                    id={person.userId}
                                    name={person.name}
                                    src={person.avatarUrl}
                                    size="32px"
                                    type="round"
                                />
                                <span className={styles.rowText}>
                                    <span className={styles.rowLabel}>{person.name}</span>
                                    <span className={styles.description}>{person.userId}</span>
                                </span>
                                <Button size="md" kind="secondary" onClick={() => vm.unhidePerson(person.userId)}>
                                    {_t("activities|privacy|unhide")}
                                </Button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <Text as="p" size="sm" className={styles.description}>
                        {_t("activities|privacy|hidden_people_empty")}
                    </Text>
                )}
            </section>

            <section className={styles.section} aria-labelledby={`${base}-what`}>
                <H3 id={`${base}-what`} className={styles.heading}>
                    {_t("activities|privacy|what")}
                </H3>
                {(Object.keys(kindLabels) as SharedKind[]).map((kind) => (
                    <ToggleRow
                        key={kind}
                        id={`${base}-kind-${kind}`}
                        label={kindLabels[kind]}
                        checked={snapshot.kinds[kind]}
                        disabled={off}
                        onChange={(on) => vm.setKind(kind, on)}
                    />
                ))}
                <ToggleRow
                    id={`${base}-details`}
                    label={_t("activities|privacy|details")}
                    description={_t("activities|privacy|details_description")}
                    checked={snapshot.showDetails}
                    disabled={off}
                    onChange={vm.setShowDetails}
                />
            </section>

            <section className={styles.section} aria-labelledby={`${base}-joining`}>
                <H3 id={`${base}-joining`} className={styles.heading}>
                    {_t("activities|privacy|joining")}
                </H3>
                <ToggleRow
                    id={`${base}-ask`}
                    label={_t("activities|privacy|ask_to_join")}
                    description={_t("activities|privacy|ask_to_join_description")}
                    checked={snapshot.allowAskToJoin}
                    disabled={off}
                    onChange={vm.setAllowAskToJoin}
                />
                <ToggleRow
                    id={`${base}-friends-join`}
                    label={_t("activities|privacy|friends_join")}
                    description={_t("activities|privacy|friends_join_description")}
                    checked={snapshot.friendsJoinWithoutAsking}
                    disabled={off}
                    onChange={vm.setFriendsJoinWithoutAsking}
                />
            </section>

            <section className={styles.section} aria-labelledby={`${base}-history`}>
                <H3 id={`${base}-history`} className={styles.heading}>
                    {_t("activities|recent_activity")}
                </H3>
                <ToggleRow
                    id={`${base}-keep-history`}
                    label={_t("activities|privacy|keep_history")}
                    description={_t("activities|privacy|keep_history_description")}
                    checked={snapshot.keepHistory}
                    onChange={vm.setKeepHistory}
                />
                {snapshot.keepHistory && (
                    <div
                        role="radiogroup"
                        aria-label={_t("activities|privacy|history_audience")}
                        className={styles.radios}
                    >
                        <RadioRow
                            name={`${base}-history-audience`}
                            value="friends"
                            current={snapshot.historyAudience}
                            label={_t("activities|privacy|history_friends")}
                            onSelect={vm.setHistoryAudience}
                        />
                        <RadioRow
                            name={`${base}-history-audience`}
                            value="same"
                            current={snapshot.historyAudience}
                            label={_t("activities|privacy|history_same")}
                            onSelect={vm.setHistoryAudience}
                        />
                        <RadioRow
                            name={`${base}-history-audience`}
                            value="nobody"
                            current={snapshot.historyAudience}
                            label={_t("activities|privacy|history_nobody")}
                            onSelect={vm.setHistoryAudience}
                        />
                    </div>
                )}
                <div>
                    <Button size="md" kind="secondary" destructive onClick={vm.clearHistory}>
                        {_t("activities|clear_history")}
                    </Button>
                </div>
            </section>

            <section className={styles.section} aria-labelledby={`${base}-preview`}>
                <H3 id={`${base}-preview`} className={styles.heading}>
                    {_t("activities|privacy|preview")}
                </H3>
                <div className={styles.segments} role="radiogroup" aria-labelledby={`${base}-preview`}>
                    {(["friend", "space", "other"] as PreviewViewer[])
                        .filter((viewer) => viewer !== "space" || !!previewSpace)
                        .map((viewer) => (
                            <button
                                key={viewer}
                                type="button"
                                role="radio"
                                aria-checked={snapshot.preview.viewer === viewer}
                                className={styles.segment}
                                onClick={() =>
                                    vm.setPreviewViewer(viewer, viewer === "space" ? previewSpace?.id : undefined)
                                }
                            >
                                {viewer === "friend"
                                    ? _t("activities|privacy|preview_friend")
                                    : viewer === "space"
                                      ? _t("activities|privacy|preview_space", { space: previewSpace.name })
                                      : _t("activities|privacy|preview_other")}
                            </button>
                        ))}
                </div>
                {snapshot.preview.viewer === "space" && snapshot.spaces.length > 1 && (
                    <select
                        className={styles.select}
                        aria-label={_t("activities|privacy|preview_space_select")}
                        value={previewSpace?.id}
                        onChange={(event) => vm.setPreviewViewer("space", event.target.value)}
                    >
                        {snapshot.spaces.map((space) => (
                            <option key={space.id} value={space.id}>
                                {space.name}
                            </option>
                        ))}
                    </select>
                )}
                <div className={styles.preview} aria-live="polite">
                    {snapshot.preview.example && snapshot.preview.activities.length > 0 && (
                        <Text as="p" size="xs" className={styles.description}>
                            {_t("activities|privacy|preview_example")}
                        </Text>
                    )}
                    {snapshot.preview.activities.length ? (
                        snapshot.preview.activities.map((activity) => (
                            <ActivityCard key={activity.id} activity={activity} now={now} />
                        ))
                    ) : (
                        <Text as="p" size="sm" weight="medium" className={styles.nothing}>
                            {_t("activities|privacy|preview_nothing")}
                        </Text>
                    )}
                </div>
            </section>
        </div>
    );
}
