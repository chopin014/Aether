/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import {
    Button,
    Form,
    IconButton,
    InlineSpinner,
    Menu,
    MenuItem,
    Search,
    Separator,
    Text,
} from "@vector-im/compound-web";
import {
    ArrowRightIcon,
    ChevronRightIcon,
    CopyIcon,
    DeleteIcon,
    DragListIcon,
    EditIcon,
    LockSolidIcon,
    OverflowHorizontalIcon,
    UserIcon,
    UserProfileIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { _t } from "../../core/i18n/i18n";
import { RoleDot, RoleIcon, RoleName } from "../RoleAppearance";
import { type RoleListItem, type ServerRolesViewModel, type ServerRolesViewSnapshot } from "./ServerRolesView";
import { RoleApplyBanner } from "./RoleApplyBanner";
import styles from "./ServerRolesView.module.css";

interface RoleListPageProps {
    vm: ServerRolesViewModel;
    snapshot: ServerRolesViewSnapshot;
}

/** The list of a server's roles, highest first, which people with Manage Roles can reorder by dragging. */
export function RoleListPage({ vm, snapshot }: RoleListPageProps): JSX.Element {
    const { roles, query, canManage, canSetUp } = snapshot;
    const [dragging, setDragging] = useState<string>();
    const [dropBefore, setDropBefore] = useState<number>();
    const [confirmDelete, setConfirmDelete] = useState<string>();
    const filtered = roles.filter((role) => role.name.toLowerCase().includes(query.trim().toLowerCase()));
    // Dragging changes the whole order, so it is only offered on the full list.
    const reorderable = canManage && !query.trim();

    const drop = (): void => {
        if (dragging === undefined || dropBefore === undefined) return;
        const order = roles.map((role) => role.id).filter((id) => id !== dragging);
        const target = roles[dropBefore]?.id;
        const index = target === undefined ? order.length : order.indexOf(target);
        order.splice(index < 0 ? order.length : index, 0, dragging);
        setDragging(undefined);
        setDropBefore(undefined);
        if (order.join() !== roles.map((role) => role.id).join()) vm.reorderRoles(order);
    };

    return (
        <div className={styles.listPage}>
            <header className={styles.header}>
                <Text as="h2" size="lg" weight="semibold" className={styles.title}>
                    {_t("desktop|roles|title")}
                </Text>
                <Text as="p" size="sm" className={styles.subtitle}>
                    {_t("desktop|roles|subtitle")}
                </Text>
            </header>

            <RoleApplyBanner vm={vm} status={snapshot.status} />

            {canSetUp && (
                <section className={styles.setupCard} aria-labelledby="roles-setup-title">
                    <Text as="h3" size="md" weight="semibold" id="roles-setup-title">
                        {_t("desktop|roles|setup_title")}
                    </Text>
                    <Text as="p" size="sm" className={styles.muted}>
                        {_t("desktop|roles|setup_description")}
                    </Text>
                    {snapshot.setupSummary.length > 0 && (
                        <ul className={styles.setupList}>
                            {snapshot.setupSummary.map((line) => (
                                <li key={line}>
                                    <Text size="sm">{line}</Text>
                                </li>
                            ))}
                        </ul>
                    )}
                    <Button kind="primary" size="md" onClick={vm.setUpRoles} disabled={snapshot.busy}>
                        {snapshot.busy && <InlineSpinner />}
                        {_t("desktop|roles|setup_action")}
                    </Button>
                </section>
            )}

            <button type="button" className={styles.everyoneCard} onClick={() => vm.openRole("everyone")}>
                <span className={styles.everyoneIcon} aria-hidden="true">
                    <UserProfileIcon />
                </span>
                <span className={styles.everyoneText}>
                    <Text as="span" size="md" weight="semibold">
                        {_t("desktop|roles|default_permissions")}
                    </Text>
                    <Text as="span" size="sm" className={styles.muted}>
                        {_t("desktop|roles|default_permissions_description", { count: snapshot.memberCount })}
                    </Text>
                </span>
                <ChevronRightIcon className={styles.chevron} aria-hidden="true" />
            </button>

            <div className={styles.toolbar}>
                <Form.Root className={styles.searchForm} onSubmit={(event) => event.preventDefault()}>
                    <Search
                        name="roleSearch"
                        placeholder={_t("desktop|roles|search")}
                        aria-label={_t("desktop|roles|search")}
                        value={query}
                        onChange={(event) => vm.setQuery(event.target.value)}
                    />
                </Form.Root>
                {canManage && (
                    <Button kind="primary" size="md" onClick={vm.createRole} disabled={snapshot.busy}>
                        {_t("desktop|roles|create")}
                    </Button>
                )}
            </div>
            <Text as="p" size="sm" className={styles.muted}>
                {_t("desktop|roles|hierarchy_hint")}
            </Text>

            <div className={styles.table} role="table" aria-label={_t("desktop|roles|title")}>
                <div className={styles.tableHead} role="row">
                    <Text as="span" size="sm" weight="semibold" role="columnheader">
                        {_t("desktop|roles|count", { count: roles.length })}
                    </Text>
                    <Text as="span" size="sm" weight="semibold" role="columnheader">
                        {_t("desktop|roles|members")}
                    </Text>
                    <span role="columnheader" aria-label={_t("desktop|roles|actions")} />
                </div>
                {filtered.length === 0 && (
                    <Text as="p" size="sm" className={styles.empty}>
                        {roles.length === 0 ? _t("desktop|roles|empty") : _t("desktop|roles|no_results")}
                    </Text>
                )}
                {filtered.map((role, index) => (
                    <RoleRow
                        key={role.id}
                        role={role}
                        draggable={reorderable && role.editable}
                        dragging={dragging === role.id}
                        dropTarget={dragging !== undefined && dropBefore === index}
                        onDragStart={() => setDragging(role.id)}
                        onDragOver={(after) => {
                            if (dragging === undefined || !role.editable) return;
                            setDropBefore(after ? index + 1 : index);
                        }}
                        onDragEnd={() => {
                            setDragging(undefined);
                            setDropBefore(undefined);
                        }}
                        onDrop={drop}
                        onEdit={() => vm.openRole(role.id)}
                        onViewAs={role.viewable ? () => vm.viewAsRole(role.id) : undefined}
                        onDuplicate={canManage ? () => vm.duplicateRole(role.id) : undefined}
                        onDelete={role.editable && canManage ? () => setConfirmDelete(role.id) : undefined}
                        confirmingDelete={confirmDelete === role.id}
                        onConfirmDelete={() => {
                            setConfirmDelete(undefined);
                            vm.deleteRole(role.id);
                        }}
                        onCancelDelete={() => setConfirmDelete(undefined)}
                    />
                ))}
                {dragging !== undefined && dropBefore === filtered.length && <div className={styles.dropLine} />}
            </div>
        </div>
    );
}

interface RoleRowProps {
    role: RoleListItem;
    draggable: boolean;
    dragging: boolean;
    dropTarget: boolean;
    onDragStart: () => void;
    /** Called while something is dragged over the row, saying whether it would land after it. */
    onDragOver: (after: boolean) => void;
    onDragEnd: () => void;
    onDrop: () => void;
    onEdit: () => void;
    onViewAs?: () => void;
    onDuplicate?: () => void;
    onDelete?: () => void;
    confirmingDelete: boolean;
    onConfirmDelete: () => void;
    onCancelDelete: () => void;
}

function RoleRow(props: RoleRowProps): JSX.Element {
    const { role } = props;
    const [menuOpen, setMenuOpen] = useState(false);
    const [hovered, setHovered] = useState(false);
    return (
        <>
            {props.dropTarget && <div className={styles.dropLine} />}
            <div
                className={classNames(styles.roleRow, props.dragging && styles.roleRowDragging)}
                role="row"
                draggable={props.draggable}
                onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", role.id);
                    props.onDragStart();
                }}
                onDragOver={(event) => {
                    event.preventDefault();
                    const box = event.currentTarget.getBoundingClientRect();
                    props.onDragOver(event.clientY > box.top + box.height / 2);
                }}
                onDrop={(event) => {
                    event.preventDefault();
                    props.onDrop();
                }}
                onDragEnd={props.onDragEnd}
                onMouseEnter={() => setHovered(true)}
                onMouseLeave={() => setHovered(false)}
            >
                <span className={styles.roleCell} role="cell">
                    <span className={styles.dragHandle} aria-hidden="true">
                        {props.draggable ? <DragListIcon /> : !role.editable ? <LockSolidIcon /> : null}
                    </span>
                    {role.icon ? (
                        <RoleIcon icon={role.icon} roleName={role.name} size={20} />
                    ) : (
                        <RoleDot colours={role.colours} className={styles.rowDot} />
                    )}
                    <button type="button" className={styles.roleNameButton} onClick={props.onEdit}>
                        <RoleName colours={role.colours} animate={hovered}>
                            {role.name}
                        </RoleName>
                    </button>
                </span>
                <span className={styles.countCell} role="cell">
                    <Text as="span" size="sm">
                        {role.memberCount}
                    </Text>
                    <UserIcon className={styles.countIcon} aria-label={_t("desktop|roles|members")} />
                </span>
                <span className={styles.actionsCell} role="cell">
                    {props.confirmingDelete ? (
                        <span className={styles.confirmDelete} role="alert">
                            <Text as="span" size="sm">
                                {_t("desktop|roles|delete_confirm", { name: role.name })}
                            </Text>
                            <Button kind="tertiary" size="md" onClick={props.onCancelDelete}>
                                {_t("action|cancel")}
                            </Button>
                            <Button kind="primary" destructive size="md" onClick={props.onConfirmDelete}>
                                {_t("action|delete")}
                            </Button>
                        </span>
                    ) : (
                        <>
                            <IconButton
                                size="32px"
                                tooltip={role.editable ? _t("desktop|roles|edit") : _t("desktop|roles|view")}
                                onClick={props.onEdit}
                            >
                                <EditIcon />
                            </IconButton>
                            {(props.onViewAs || props.onDuplicate || props.onDelete) && (
                                <Menu
                                    open={menuOpen}
                                    onOpenChange={setMenuOpen}
                                    title={_t("desktop|roles|more", { name: role.name })}
                                    showTitle={false}
                                    side="bottom"
                                    align="end"
                                    trigger={
                                        <IconButton size="32px" tooltip={_t("desktop|roles|more", { name: role.name })}>
                                            <OverflowHorizontalIcon />
                                        </IconButton>
                                    }
                                >
                                    {/* Discord's order: Duplicate, View Server As Role, then Delete apart. */}
                                    {props.onDuplicate && (
                                        <MenuItem
                                            Icon={CopyIcon}
                                            label={_t("desktop|roles|duplicate")}
                                            onSelect={props.onDuplicate}
                                        />
                                    )}
                                    {props.onViewAs && (
                                        <MenuItem
                                            Icon={ArrowRightIcon}
                                            label={_t("desktop|roles|view_as_role")}
                                            onSelect={props.onViewAs}
                                        />
                                    )}
                                    {props.onDelete && (props.onDuplicate || props.onViewAs) && <Separator />}
                                    {props.onDelete && (
                                        <MenuItem
                                            Icon={DeleteIcon}
                                            kind="critical"
                                            label={_t("desktop|roles|delete")}
                                            onSelect={props.onDelete}
                                        />
                                    )}
                                </Menu>
                            )}
                        </>
                    )}
                </span>
            </div>
        </>
    );
}
