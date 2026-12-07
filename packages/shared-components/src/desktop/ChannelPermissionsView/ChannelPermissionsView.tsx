/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useRef, useState } from "react";
import { Avatar, Button, Form, IconButton, Search, Text, ToggleInput } from "@vector-im/compound-web";
import {
    CheckIcon,
    CloseIcon,
    DeleteIcon,
    LockSolidIcon,
    PlusIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { _t } from "../../core/i18n/i18n";
import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { RoleDot, type RoleColoursValue } from "../RoleAppearance";
import { EnforcementBadge, RoleApplyBanner, type RoleApplyStatus, type RoleEnforcement } from "../ServerRolesView";
import styles from "./ChannelPermissionsView.module.css";

/** What an override says about one permission: allow it, take it away, or leave it to the server's roles. */
export type OverrideValue = "allow" | "inherit" | "deny";

/** A role or a member a channel can let in or set overrides for. */
export interface ChannelPermissionTarget {
    /** `role:<role ID>` or `member:<user ID>`. */
    key: string;
    kind: "role" | "member";
    name: string;
    /** A role's colours. */
    colours?: RoleColoursValue;
    /** A member's avatar. */
    avatarUrl?: string;
    /** A member's user ID, shown under their name. */
    detail?: string;
}

/** A role or member listed on the page, which the user may or may not take off it. */
export interface ChannelTargetItem extends ChannelPermissionTarget {
    removable: boolean;
}

/** One permission's three-way switch in the advanced editor. */
export interface ChannelOverridePermission {
    id: string;
    title: string;
    description: string;
    enforcement: RoleEnforcement;
    value: OverrideValue;
    /** Why the user may not change it, or undefined when they may. */
    lockedReason?: string;
}

/** A group of permissions with its heading. */
export interface ChannelOverrideGroup {
    id: string;
    title: string;
    permissions: ChannelOverridePermission[];
}

/** The search for a role or member to add, open under the button that opened it. */
export interface ChannelTargetPicker {
    /** Whether the pick gets access to the private channel or an override in the advanced editor. */
    purpose: "access" | "override";
    query: string;
    results: ChannelPermissionTarget[];
}

/** What a channel's Permissions page shows. */
export interface ChannelPermissionsViewSnapshot {
    /** Why the user can change nothing here, or undefined when they may. */
    lockedReason?: string;
    isPrivate: boolean;
    /** Who may view the private channel besides owners and administrators, roles first. */
    access: ChannelTargetItem[];
    /** Roles and members with overrides, the everyone role first. */
    overrides: ChannelTargetItem[];
    /** The override open in the advanced editor. */
    selectedKey: string;
    /** The selected override's switches. */
    groups: ChannelOverrideGroup[];
    picker?: ChannelTargetPicker;
    /** Whether there are changes to save. */
    dirty: boolean;
    saving: boolean;
    /** Flashes the unsaved-changes bar, as when trying to leave with changes. */
    nag: number;
    /** Why saving failed, shown in the unsaved-changes bar. */
    saveError?: string;
    /** Carrying the overrides into the channel: progress, and what the user lacked the power to do. */
    status: RoleApplyStatus;
}

/** What the controls of a channel's Permissions page do. */
export interface ChannelPermissionsViewActions {
    setPrivate: (isPrivate: boolean) => void;
    openPicker: (purpose: ChannelTargetPicker["purpose"]) => void;
    closePicker: () => void;
    setPickerQuery: (query: string) => void;
    pick: (key: string) => void;
    removeAccess: (key: string) => void;
    selectOverride: (key: string) => void;
    removeOverride: (key: string) => void;
    setOverride: (permission: string, value: OverrideValue) => void;
    save: () => void;
    reset: () => void;
    applyNow: () => void;
}

/** The view model behind a channel's Permissions page. */
export type ChannelPermissionsViewModel = ViewModel<ChannelPermissionsViewSnapshot, ChannelPermissionsViewActions>;

/**
 * Discord's channel permissions: make the channel private to chosen roles and members, and override any permission
 * for a role or member in this channel only.
 */
export function ChannelPermissionsView({ vm }: { vm: ChannelPermissionsViewModel }): JSX.Element {
    const snapshot = useViewModel(vm);
    const locked = !!snapshot.lockedReason;
    return (
        <div className={styles.page}>
            <RoleApplyBanner vm={vm} status={snapshot.status} />
            {snapshot.lockedReason && (
                <Text as="p" size="sm" className={styles.locked}>
                    <LockSolidIcon aria-hidden="true" width={16} height={16} />
                    {snapshot.lockedReason}
                </Text>
            )}

            <section className={styles.card} aria-labelledby="channel-private-title">
                <div className={styles.privateRow}>
                    <span className={styles.privateIcon} aria-hidden="true">
                        <LockSolidIcon width={20} height={20} />
                    </span>
                    <div className={styles.privateText}>
                        <label htmlFor="channel-private" id="channel-private-title">
                            <Text as="span" size="md" weight="semibold">
                                {_t("desktop|channel_permissions|private")}
                            </Text>
                        </label>
                        <Text as="p" size="sm" className={styles.muted} id="channel-private-description">
                            {_t("desktop|channel_permissions|private_description")}
                        </Text>
                    </div>
                    <ToggleInput
                        id="channel-private"
                        checked={snapshot.isPrivate}
                        disabled={locked}
                        aria-describedby="channel-private-description"
                        onChange={(event) => vm.setPrivate(event.target.checked)}
                    />
                </div>
                {snapshot.isPrivate && <AccessList vm={vm} snapshot={snapshot} locked={locked} />}
            </section>

            <AdvancedPermissions vm={vm} snapshot={snapshot} locked={locked} />

            {(snapshot.dirty || snapshot.saving) && <UnsavedBar vm={vm} snapshot={snapshot} />}
        </div>
    );
}

/** Who may view a private channel, and the button to let more in. */
function AccessList({
    vm,
    snapshot,
    locked,
}: {
    vm: ChannelPermissionsViewModel;
    snapshot: ChannelPermissionsViewSnapshot;
    locked: boolean;
}): JSX.Element {
    const picking = snapshot.picker?.purpose === "access";
    return (
        <div className={styles.access}>
            <div className={styles.sectionHeader}>
                <Text as="h3" size="sm" weight="semibold" id="channel-access-title">
                    {_t("desktop|channel_permissions|who_can_access")}
                </Text>
                {!locked && (
                    <Button
                        kind="secondary"
                        size="md"
                        Icon={PlusIcon}
                        aria-expanded={picking}
                        onClick={() => (picking ? vm.closePicker() : vm.openPicker("access"))}
                    >
                        {_t("desktop|channel_permissions|add_access")}
                    </Button>
                )}
            </div>
            {picking && <Picker vm={vm} picker={snapshot.picker!} />}
            {snapshot.access.length === 0 ? (
                <Text as="p" size="sm" className={styles.muted}>
                    {_t("desktop|channel_permissions|access_empty")}
                </Text>
            ) : (
                <ul className={styles.targetList} aria-labelledby="channel-access-title">
                    {snapshot.access.map((item) => (
                        <li key={item.key} className={styles.targetRow}>
                            <TargetLabel target={item} />
                            {item.removable && !locked && (
                                <IconButton
                                    size="28px"
                                    tooltip={_t("desktop|channel_permissions|remove_access", { name: item.name })}
                                    onClick={() => vm.removeAccess(item.key)}
                                >
                                    <CloseIcon />
                                </IconButton>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            <Text as="p" size="sm" className={styles.muted}>
                {_t("desktop|channel_permissions|access_admins")}
            </Text>
        </div>
    );
}

/** The roles and members with overrides, and the switches of the one selected. */
function AdvancedPermissions({
    vm,
    snapshot,
    locked,
}: {
    vm: ChannelPermissionsViewModel;
    snapshot: ChannelPermissionsViewSnapshot;
    locked: boolean;
}): JSX.Element {
    const selected = snapshot.overrides.find((item) => item.key === snapshot.selectedKey);
    const picking = snapshot.picker?.purpose === "override";
    return (
        <section className={styles.advanced} aria-labelledby="channel-advanced-title">
            <div className={styles.sectionHeader}>
                <Text as="h2" size="lg" weight="semibold" id="channel-advanced-title">
                    {_t("desktop|channel_permissions|advanced")}
                </Text>
            </div>
            <div className={styles.advancedBody}>
                <div className={styles.overrideColumn}>
                    <div className={styles.overrideColumnHeader}>
                        <Text as="span" size="sm" weight="semibold" className={styles.muted}>
                            {_t("desktop|channel_permissions|roles_and_members")}
                        </Text>
                        {!locked && (
                            <IconButton
                                size="28px"
                                tooltip={_t("desktop|channel_permissions|add_override")}
                                aria-expanded={picking}
                                onClick={() => (picking ? vm.closePicker() : vm.openPicker("override"))}
                            >
                                <PlusIcon />
                            </IconButton>
                        )}
                    </div>
                    {picking && <Picker vm={vm} picker={snapshot.picker!} />}
                    <ul
                        className={styles.overrideList}
                        aria-label={_t("desktop|channel_permissions|roles_and_members")}
                    >
                        {snapshot.overrides.map((item) => (
                            <li key={item.key}>
                                <button
                                    type="button"
                                    className={classNames(styles.overrideItem, {
                                        [styles.overrideItemSelected]: item.key === snapshot.selectedKey,
                                    })}
                                    aria-current={item.key === snapshot.selectedKey ? "true" : undefined}
                                    onClick={() => vm.selectOverride(item.key)}
                                >
                                    <TargetLabel target={item} compact />
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
                <div className={styles.switches}>
                    {selected && (
                        <div className={styles.selectedHeader}>
                            <TargetLabel target={selected} />
                            {selected.removable && !locked && (
                                <Button
                                    kind="tertiary"
                                    size="md"
                                    destructive
                                    Icon={DeleteIcon}
                                    onClick={() => vm.removeOverride(selected.key)}
                                >
                                    {_t("desktop|channel_permissions|remove_override")}
                                </Button>
                            )}
                        </div>
                    )}
                    {snapshot.groups.map((group) => (
                        <section
                            key={group.id}
                            className={styles.group}
                            aria-labelledby={`channel-override-group-${group.id}`}
                        >
                            <Text
                                as="h3"
                                size="sm"
                                weight="semibold"
                                className={styles.groupTitle}
                                id={`channel-override-group-${group.id}`}
                            >
                                {group.title}
                            </Text>
                            {group.permissions.map((permission) => (
                                <OverrideRow
                                    key={permission.id}
                                    permission={permission}
                                    locked={locked}
                                    onChange={(value) => vm.setOverride(permission.id, value)}
                                />
                            ))}
                        </section>
                    ))}
                </div>
            </div>
        </section>
    );
}

/** One permission with Discord's three-way switch: take it away, leave it to the roles, or allow it. */
function OverrideRow({
    permission,
    locked,
    onChange,
}: {
    permission: ChannelOverridePermission;
    /** Whether the whole page is locked, which already says why. */
    locked: boolean;
    onChange: (value: OverrideValue) => void;
}): JSX.Element {
    const id = `channel-override-${permission.id}`;
    const disabled = locked || !!permission.lockedReason;
    const options: Array<{ value: OverrideValue; label: string; icon: JSX.Element }> = [
        { value: "deny", label: _t("desktop|channel_permissions|deny"), icon: <CloseIcon width={16} height={16} /> },
        {
            value: "inherit",
            label: _t("desktop|channel_permissions|inherit"),
            icon: <span className={styles.slash}>/</span>,
        },
        { value: "allow", label: _t("desktop|channel_permissions|allow"), icon: <CheckIcon width={16} height={16} /> },
    ];
    return (
        <div className={styles.permissionRow}>
            <div className={styles.permissionText}>
                <span className={styles.permissionTitleRow}>
                    <Text as="span" size="md" weight="semibold" id={`${id}-title`}>
                        {permission.title}
                    </Text>
                    <EnforcementBadge enforcement={permission.enforcement} />
                </span>
                <Text as="p" size="sm" className={styles.muted} id={`${id}-description`}>
                    {permission.description}
                </Text>
                {permission.lockedReason && !locked && (
                    <Text as="p" size="sm" className={styles.lockReason}>
                        {permission.lockedReason}
                    </Text>
                )}
            </div>
            <div
                className={styles.triState}
                role="radiogroup"
                aria-labelledby={`${id}-title`}
                aria-describedby={`${id}-description`}
            >
                {options.map((option) => (
                    <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={permission.value === option.value}
                        aria-label={option.label}
                        title={option.label}
                        disabled={disabled}
                        className={classNames(styles.triOption, styles[option.value], {
                            [styles.triOptionChecked]: permission.value === option.value,
                        })}
                        onClick={() => onChange(option.value)}
                    >
                        {option.icon}
                    </button>
                ))}
            </div>
        </div>
    );
}

/** A role's dot and name, or a member's avatar, name and user ID. */
function TargetLabel({ target, compact }: { target: ChannelPermissionTarget; compact?: boolean }): JSX.Element {
    return (
        <span className={styles.target}>
            {target.kind === "role" ? (
                <RoleDot colours={target.colours} className={styles.targetDot} />
            ) : (
                <Avatar id={target.key} name={target.name} src={target.avatarUrl} size={compact ? "20px" : "28px"} />
            )}
            <span className={styles.targetText}>
                <Text as="span" size="sm" weight="semibold" className={styles.targetName}>
                    {target.name}
                </Text>
                {!compact && target.detail && (
                    <Text as="span" size="xs" className={styles.muted}>
                        {target.detail}
                    </Text>
                )}
            </span>
        </span>
    );
}

/** The search for a role or member to add. */
function Picker({ vm, picker }: { vm: ChannelPermissionsViewModel; picker: ChannelTargetPicker }): JSX.Element {
    return (
        <div className={styles.picker}>
            <Form.Root onSubmit={(event) => event.preventDefault()}>
                <Search
                    name="channelPermissionTarget"
                    placeholder={_t("desktop|channel_permissions|search_targets")}
                    aria-label={_t("desktop|channel_permissions|search_targets")}
                    value={picker.query}
                    autoFocus
                    onChange={(event) => vm.setPickerQuery(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Escape") vm.closePicker();
                    }}
                />
            </Form.Root>
            {picker.results.length === 0 ? (
                <Text as="p" size="sm" className={styles.muted} role="status">
                    {_t("desktop|channel_permissions|no_targets")}
                </Text>
            ) : (
                <ul className={styles.pickerList} aria-label={_t("desktop|channel_permissions|search_targets")}>
                    {picker.results.map((target) => (
                        <li key={target.key}>
                            <button type="button" className={styles.pickerItem} onClick={() => vm.pick(target.key)}>
                                <TargetLabel target={target} />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/** Discord's "Careful — you have unsaved changes!" bar, which shakes when someone tries to leave without saving. */
function UnsavedBar({
    vm,
    snapshot,
}: {
    vm: ChannelPermissionsViewModel;
    snapshot: ChannelPermissionsViewSnapshot;
}): JSX.Element {
    const [shake, setShake] = useState(false);
    const lastNag = useRef(snapshot.nag);
    useEffect(() => {
        if (snapshot.nag === lastNag.current) return;
        lastNag.current = snapshot.nag;
        setShake(true);
        const timer = window.setTimeout(() => setShake(false), 600);
        return () => window.clearTimeout(timer);
    }, [snapshot.nag]);
    return (
        <div
            className={classNames(styles.unsavedBar, shake && styles.unsavedBarShake)}
            role="region"
            aria-label={_t("desktop|roles|unsaved")}
        >
            <Text as="span" size="sm" weight="semibold" className={styles.unsavedText} role="status">
                {snapshot.saveError ?? _t("desktop|roles|unsaved")}
            </Text>
            <Button kind="tertiary" size="md" onClick={vm.reset} disabled={snapshot.saving}>
                {_t("desktop|roles|reset")}
            </Button>
            <Button kind="primary" size="md" onClick={vm.save} disabled={snapshot.saving || !snapshot.dirty}>
                {_t("desktop|roles|save")}
            </Button>
        </div>
    );
}
