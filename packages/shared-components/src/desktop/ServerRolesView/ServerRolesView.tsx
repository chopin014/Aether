/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { type RoleColoursValue, type RoleIconValue } from "../RoleAppearance";
import { RoleListPage } from "./RoleListPage";
import { RoleEditorPage } from "./RoleEditorPage";
import styles from "./ServerRolesView.module.css";

/** How a role colours names: one colour, a gradient, or the holographic blend. */
export type RoleStyle = "solid" | "gradient" | "holographic";

/** A role as listed. */
export interface RoleListItem {
    id: string;
    name: string;
    colours?: RoleColoursValue;
    icon?: RoleIconValue;
    memberCount: number;
    /** Whether the user may edit it: it ranks below their highest role, or they own the server. */
    editable: boolean;
    /** Whether the user may view the server as someone holding it, to check what it can see and do. */
    viewable: boolean;
}

/** Where a permission is enforced, shown as a badge beside it. */
export type RoleEnforcement = "server" | "server_unencrypted" | "app";

/** One permission switch. */
export interface RolePermissionItem {
    id: string;
    title: string;
    description: string;
    enabled: boolean;
    enforcement: RoleEnforcement;
    /** One of the powerful permissions for trusted people only. */
    elevated: boolean;
    /** Why the user may not switch it, or undefined when they may. */
    lockedReason?: string;
    /** The role's event lists it, but it does not count until someone allowed to grant it saves the role. */
    unconfirmed?: boolean;
}

/** A group of permissions with its heading. */
export interface RolePermissionGroup {
    id: string;
    title: string;
    permissions: RolePermissionItem[];
}

/** A person holding, or able to be given, a role. */
export interface RoleMemberItem {
    userId: string;
    name: string;
    avatarUrl?: string;
    /** Whether the user may take the role from them. */
    removable: boolean;
}

/** The role being edited, with the changes not saved yet. */
export interface RoleEditorSnapshot {
    roleId: string;
    isEveryone: boolean;
    tab: "display" | "permissions" | "members";
    /** Why the user may not edit this role, or undefined when they may. */
    lockedReason?: string;
    name: string;
    style: RoleStyle;
    colours?: RoleColoursValue;
    icon?: RoleIconValue;
    hoist: boolean;
    mentionable: boolean;
    /** Whether icons can be uploaded: they need the homeserver's media repository. */
    canUploadIcon: boolean;
    permissionQuery: string;
    permissionGroups: RolePermissionGroup[];
    /** Whether the role grants anything, for the "Clear permissions" button. */
    hasPermissions: boolean;
    members: RoleMemberItem[];
    memberQuery: string;
    /** People the role can be given to, matching the member query. */
    candidates: RoleMemberItem[];
    /** Whether the user may give and take this role. */
    canManageMembers: boolean;
    /** Whether the user may view the server as someone holding this role. */
    viewable: boolean;
    /** Whether there are changes to save. */
    dirty: boolean;
    saving: boolean;
    /** Flashes the unsaved-changes bar, as when trying to leave with changes. */
    nag: number;
    error?: string;
}

/** Progress of carrying the roles into the server's rooms, and what could not be done. */
export interface RoleApplyStatus {
    /** Rooms done and to do while it runs, and whether it is waiting out the homeserver's rate limit. */
    progress?: { done: number; total: number; waiting?: boolean };
    /** Rooms whose permissions don't match the roles yet. */
    outOfDate: number;
    /** Plain-language notes on how Matrix carries the roles out, such as permissions given by rank. */
    notes: string[];
    error?: string;
}

/** What the Roles page of server settings shows. */
export interface ServerRolesViewSnapshot {
    /** Whether the user may change roles at all. */
    canManage: boolean;
    /** Whether the server has no roles yet, and the user may set them up from today's power levels. */
    canSetUp: boolean;
    /** What setting up would create, in plain words. */
    setupSummary: string[];
    query: string;
    roles: RoleListItem[];
    /** How many people the everyone role covers. */
    memberCount: number;
    /** The role being edited, or undefined on the role list. */
    editor?: RoleEditorSnapshot;
    status: RoleApplyStatus;
    busy: boolean;
}

/** What the Roles page's controls do. */
export interface ServerRolesViewActions {
    setQuery: (query: string) => void;
    setUpRoles: () => void;
    createRole: () => void;
    openRole: (roleId: string) => void;
    closeEditor: () => void;
    duplicateRole: (roleId: string) => void;
    deleteRole: (roleId: string) => void;
    /** Reorder roles, listed from the highest, after a drag. */
    reorderRoles: (order: string[]) => void;
    applyNow: () => void;
    /**
     * See the server as someone holding just this role would, leaving the settings. With unsaved changes it flashes
     * the unsaved-changes bar instead.
     */
    viewAsRole: (roleId: string) => void;
    setTab: (tab: RoleEditorSnapshot["tab"]) => void;
    setName: (name: string) => void;
    setStyle: (style: RoleStyle) => void;
    /** Set one colour: 0 is the primary, 1 the secondary. `undefined` clears the colour of a solid role. */
    setColour: (index: 0 | 1, colour: string | undefined) => void;
    setGradient: (colours: RoleColoursValue) => void;
    setEmojiIcon: (emoji: string | undefined) => void;
    uploadIcon: (file: File) => void;
    setHoist: (hoist: boolean) => void;
    setMentionable: (mentionable: boolean) => void;
    setPermissionQuery: (query: string) => void;
    togglePermission: (permission: string, enabled: boolean) => void;
    clearPermissions: () => void;
    setMemberQuery: (query: string) => void;
    addMember: (userId: string) => void;
    removeMember: (userId: string) => void;
    save: () => void;
    reset: () => void;
}

/** The view model behind the Roles page. */
export type ServerRolesViewModel = ViewModel<ServerRolesViewSnapshot, ServerRolesViewActions>;

/**
 * Discord's Roles settings for a server: the list of roles in rank order, and an editor for each role with its look,
 * its permissions and its members.
 */
export function ServerRolesView({ vm }: { vm: ServerRolesViewModel }): JSX.Element {
    const snapshot = useViewModel(vm);
    return (
        <div className={styles.page}>
            {snapshot.editor ? (
                <RoleEditorPage vm={vm} snapshot={snapshot} editor={snapshot.editor} />
            ) : (
                <RoleListPage vm={vm} snapshot={snapshot} />
            )}
        </div>
    );
}
