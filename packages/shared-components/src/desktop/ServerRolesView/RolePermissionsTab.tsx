/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { Form, Search, Text, ToggleInput, Tooltip } from "@vector-im/compound-web";
import classNames from "classnames";

import { _t } from "../../core/i18n/i18n";
import {
    type RoleEditorSnapshot,
    type RoleEnforcement,
    type RolePermissionItem,
    type ServerRolesViewModel,
} from "./ServerRolesView";
import styles from "./ServerRolesView.module.css";

/** The permission switches of a role, grouped as in Discord, each saying where it is enforced. */
export function RolePermissionsTab({
    vm,
    editor,
}: {
    vm: ServerRolesViewModel;
    editor: RoleEditorSnapshot;
}): JSX.Element {
    const query = editor.permissionQuery.trim().toLowerCase();
    const groups = editor.permissionGroups
        .map((group) => ({
            ...group,
            permissions: group.permissions.filter(
                (p) => !query || p.title.toLowerCase().includes(query) || p.description.toLowerCase().includes(query),
            ),
        }))
        .filter((group) => group.permissions.length > 0);
    const found = groups.reduce((count, group) => count + group.permissions.length, 0);
    return (
        <div className={styles.permissionsTab}>
            <Form.Root onSubmit={(event) => event.preventDefault()}>
                <Search
                    name="permissionSearch"
                    placeholder={_t("desktop|roles|search_permissions")}
                    aria-label={_t("desktop|roles|search_permissions")}
                    value={editor.permissionQuery}
                    onChange={(event) => vm.setPermissionQuery(event.target.value)}
                />
            </Form.Root>
            {query && (
                <Text as="p" size="sm" className={styles.muted} role="status">
                    {_t("desktop|roles|permissions_found", { count: found })}
                </Text>
            )}
            {groups.map((group, index) => (
                <section key={group.id} className={styles.permissionGroup} aria-labelledby={`perm-group-${group.id}`}>
                    <div className={styles.permissionGroupHeader}>
                        <Text as="h3" size="md" weight="semibold" id={`perm-group-${group.id}`}>
                            {group.title}
                        </Text>
                        {index === 0 && !editor.lockedReason && editor.hasPermissions && (
                            <button type="button" className={styles.linkButton} onClick={vm.clearPermissions}>
                                {_t("desktop|roles|clear_permissions")}
                            </button>
                        )}
                    </div>
                    {group.permissions.map((permission) => (
                        <PermissionRow
                            key={permission.id}
                            permission={permission}
                            disabled={!!editor.lockedReason}
                            onChange={(enabled) => vm.togglePermission(permission.id, enabled)}
                        />
                    ))}
                </section>
            ))}
        </div>
    );
}

function PermissionRow({
    permission,
    disabled,
    onChange,
}: {
    permission: RolePermissionItem;
    disabled: boolean;
    onChange: (enabled: boolean) => void;
}): JSX.Element {
    const id = `permission-${permission.id}`;
    return (
        <div className={styles.permissionRow}>
            <div className={styles.permissionText}>
                <span className={styles.permissionTitleRow}>
                    <label htmlFor={id}>
                        <Text as="span" size="md" weight="semibold">
                            {permission.title}
                        </Text>
                    </label>
                    <EnforcementBadge enforcement={permission.enforcement} />
                    {permission.elevated && (
                        <Tooltip description={_t("desktop|roles|elevated_tooltip")}>
                            <span className={classNames(styles.badge, styles.badgeElevated)}>
                                {_t("desktop|roles|elevated")}
                            </span>
                        </Tooltip>
                    )}
                </span>
                <Text as="p" size="sm" className={styles.muted} id={`${id}-description`}>
                    {permission.description}
                </Text>
                {permission.unconfirmed && (
                    <Text as="p" size="sm" className={styles.warningText}>
                        {_t("desktop|roles|permission_unconfirmed")}
                    </Text>
                )}
                {permission.lockedReason && !disabled && (
                    <Text as="p" size="sm" className={styles.lockReason}>
                        {permission.lockedReason}
                    </Text>
                )}
            </div>
            <ToggleInput
                id={id}
                checked={permission.enabled}
                disabled={disabled || !!permission.lockedReason}
                aria-describedby={`${id}-description`}
                onChange={(event) => onChange(event.target.checked)}
            />
        </div>
    );
}

/** Where a permission is enforced: by the homeserver for everyone, or only by Aether apps. */
export function EnforcementBadge({ enforcement }: { enforcement: RoleEnforcement }): JSX.Element {
    const label: Record<RoleEnforcement, string> = {
        server: _t("desktop|roles|enforced_server"),
        server_unencrypted: _t("desktop|roles|enforced_unencrypted"),
        app: _t("desktop|roles|enforced_app"),
    };
    const tooltip: Record<RoleEnforcement, string> = {
        server: _t("desktop|roles|enforced_server_tooltip"),
        server_unencrypted: _t("desktop|roles|enforced_unencrypted_tooltip"),
        app: _t("desktop|roles|enforced_app_tooltip"),
    };
    return (
        <Tooltip description={tooltip[enforcement]}>
            <span className={classNames(styles.badge, enforcement === "server" ? styles.badgeServer : styles.badgeApp)}>
                {label[enforcement]}
            </span>
        </Tooltip>
    );
}
