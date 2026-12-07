/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useEffect, useRef, useState } from "react";
import { Button, IconButton, InlineSpinner, Text } from "@vector-im/compound-web";
import {
    ArrowLeftIcon,
    LockSolidIcon,
    PlusIcon,
    VisibilityOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { _t } from "../../core/i18n/i18n";
import { RoleDot, RoleName } from "../RoleAppearance";
import { type RoleEditorSnapshot, type ServerRolesViewModel, type ServerRolesViewSnapshot } from "./ServerRolesView";
import { RoleDisplayTab } from "./RoleDisplayTab";
import { RolePermissionsTab } from "./RolePermissionsTab";
import { RoleMembersTab } from "./RoleMembersTab";
import { RoleApplyBanner } from "./RoleApplyBanner";
import styles from "./ServerRolesView.module.css";

interface RoleEditorPageProps {
    vm: ServerRolesViewModel;
    snapshot: ServerRolesViewSnapshot;
    editor: RoleEditorSnapshot;
}

/** Editing one role: the roles in a side list to switch between, and tabs for its look, permissions and members. */
export function RoleEditorPage({ vm, snapshot, editor }: RoleEditorPageProps): JSX.Element {
    const tabs: Array<{ id: RoleEditorSnapshot["tab"]; label: string }> = editor.isEveryone
        ? [{ id: "permissions", label: _t("desktop|roles|tab_permissions") }]
        : [
              { id: "display", label: _t("desktop|roles|tab_display") },
              { id: "permissions", label: _t("desktop|roles|tab_permissions") },
              { id: "members", label: _t("desktop|roles|tab_members", { count: editor.members.length }) },
          ];
    const title = editor.isEveryone
        ? _t("desktop|roles|default_permissions")
        : _t("desktop|roles|edit_title", { name: editor.name || _t("desktop|roles|unnamed") });

    return (
        <div className={styles.editor}>
            <nav className={styles.sidebar} aria-label={_t("desktop|roles|title")}>
                <div className={styles.sidebarHeader}>
                    <button type="button" className={styles.back} onClick={vm.closeEditor}>
                        <ArrowLeftIcon aria-hidden="true" />
                        <Text as="span" size="md" weight="semibold">
                            {_t("action|back")}
                        </Text>
                    </button>
                    {snapshot.canManage && (
                        <IconButton size="28px" tooltip={_t("desktop|roles|create")} onClick={vm.createRole}>
                            <PlusIcon />
                        </IconButton>
                    )}
                </div>
                <ul className={styles.sidebarList}>
                    {snapshot.roles.map((role) => (
                        <li key={role.id}>
                            <button
                                type="button"
                                className={classNames(
                                    styles.sidebarItem,
                                    role.id === editor.roleId && styles.sidebarItemActive,
                                )}
                                aria-current={role.id === editor.roleId ? "page" : undefined}
                                onClick={() => vm.openRole(role.id)}
                            >
                                <RoleDot colours={role.colours} />
                                <Text as="span" size="sm" className={styles.sidebarName}>
                                    {role.name}
                                </Text>
                                {!role.editable && <LockSolidIcon className={styles.sidebarLock} aria-hidden="true" />}
                            </button>
                        </li>
                    ))}
                    <li>
                        <button
                            type="button"
                            className={classNames(styles.sidebarItem, editor.isEveryone && styles.sidebarItemActive)}
                            aria-current={editor.isEveryone ? "page" : undefined}
                            onClick={() => vm.openRole("everyone")}
                        >
                            <RoleDot />
                            <Text as="span" size="sm" className={styles.sidebarName}>
                                @everyone
                            </Text>
                        </button>
                    </li>
                </ul>
            </nav>

            <section className={styles.editorMain} aria-label={title}>
                <header className={styles.editorHeader}>
                    <Text as="h2" size="lg" weight="semibold" className={styles.editorTitle}>
                        {editor.isEveryone ? (
                            title
                        ) : (
                            <>
                                {_t("desktop|roles|edit_prefix")}{" "}
                                <RoleName colours={editor.colours} animate>
                                    {editor.name || _t("desktop|roles|unnamed")}
                                </RoleName>
                            </>
                        )}
                    </Text>
                    {editor.isEveryone && (
                        <Text as="p" size="sm" className={styles.muted}>
                            {_t("desktop|roles|everyone_description")}
                        </Text>
                    )}
                    {snapshot.canViewAsRole && (
                        <Button
                            kind="secondary"
                            size="md"
                            Icon={VisibilityOnIcon}
                            className={styles.viewAsRole}
                            disabled={editor.dirty}
                            title={editor.dirty ? _t("desktop|roles|view_as_role_save_first") : undefined}
                            onClick={() => vm.viewAsRole(editor.roleId)}
                        >
                            {_t("desktop|roles|view_as_role")}
                        </Button>
                    )}
                </header>

                <RoleApplyBanner vm={vm} status={snapshot.status} />

                {editor.lockedReason && (
                    <div className={styles.lockedNotice} role="note">
                        <LockSolidIcon aria-hidden="true" />
                        <Text as="span" size="sm">
                            {editor.lockedReason}
                        </Text>
                    </div>
                )}

                <div className={styles.tabs} role="tablist">
                    {tabs.map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            id={`role-tab-${tab.id}`}
                            aria-selected={editor.tab === tab.id}
                            aria-controls={`role-panel-${tab.id}`}
                            className={classNames(styles.tab, editor.tab === tab.id && styles.tabActive)}
                            onClick={() => vm.setTab(tab.id)}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>

                <div
                    className={styles.tabPanel}
                    role="tabpanel"
                    id={`role-panel-${editor.tab}`}
                    aria-labelledby={`role-tab-${editor.tab}`}
                >
                    {editor.tab === "display" && !editor.isEveryone && <RoleDisplayTab vm={vm} editor={editor} />}
                    {editor.tab === "permissions" && <RolePermissionsTab vm={vm} editor={editor} />}
                    {editor.tab === "members" && !editor.isEveryone && <RoleMembersTab vm={vm} editor={editor} />}
                </div>

                <UnsavedBar vm={vm} editor={editor} />
            </section>
        </div>
    );
}

/** Discord's "Careful — you have unsaved changes!" bar, which shakes when someone tries to leave without saving. */
function UnsavedBar({ vm, editor }: { vm: ServerRolesViewModel; editor: RoleEditorSnapshot }): JSX.Element | null {
    const [shake, setShake] = useState(false);
    const lastNag = useRef(editor.nag);
    useEffect(() => {
        if (editor.nag === lastNag.current) return;
        lastNag.current = editor.nag;
        setShake(true);
        const timer = setTimeout(() => setShake(false), 600);
        return () => clearTimeout(timer);
    }, [editor.nag]);
    if (!editor.dirty && !editor.error) return null;
    return (
        <div
            className={classNames(styles.unsavedBar, shake && styles.unsavedBarShake)}
            role="region"
            aria-label={_t("desktop|roles|unsaved")}
        >
            <Text as="span" size="sm" weight="semibold" className={styles.unsavedText}>
                {editor.error ?? _t("desktop|roles|unsaved")}
            </Text>
            <Button kind="tertiary" size="md" onClick={vm.reset} disabled={editor.saving}>
                {_t("desktop|roles|reset")}
            </Button>
            <Button kind="primary" size="md" onClick={vm.save} disabled={editor.saving || !editor.dirty}>
                {editor.saving && <InlineSpinner />}
                {_t("desktop|roles|save")}
            </Button>
        </div>
    );
}
