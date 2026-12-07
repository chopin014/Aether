/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type ChannelOverrideGroup,
    type ChannelPermissionTarget,
    type ChannelPermissionsViewActions,
    type ChannelPermissionsViewSnapshot,
    type ChannelTargetItem,
    type ChannelTargetPicker,
    type OverrideValue,
} from "@element-hq/web-shared-components";
import { EventType, type MatrixClient, type MatrixEvent, type Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { mediaFromMxc } from "../../customisations/Media";
import {
    CHANNEL_PERMISSIONS_EVENT_TYPE,
    EVERYONE_ROLE_ID,
    type PermissionOverwrite,
    readOverwrites,
} from "../../roles/roleEvents";
import { PERMISSION_CATEGORIES, PERMISSION_INFO, PERMISSIONS, type Permission } from "../../roles/permissions";
import { channelOverwrites, RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { type ServerRoles } from "../../roles/ServerRoles";
import { applyServerRoles, needsWrite, planServerRoles, roomKind, setChannelOverwrites } from "../../roles/applyRoles";
import { roleNotes } from "./roleNotes";

interface Props {
    client: MatrixClient;
    /** The server whose roles apply in the channel. */
    space: Room;
    room: Room;
}

/** How many roles and members the search offers at most. */
const MAX_RESULTS = 20;

/** State of the channel that changes what the page shows or whether the channel matches its overrides. */
const CHANNEL_STATE = new Set<string>([
    CHANNEL_PERMISSIONS_EVENT_TYPE,
    EventType.RoomPowerLevels,
    EventType.RoomJoinRules,
    EventType.RoomMember,
]);

const roleKey = (id: string): string => `role:${id}`;
const memberKey = (userId: string): string => `member:${userId}`;
const keyOf = (overwrite: Pick<PermissionOverwrite, "type" | "id">): string =>
    overwrite.type === "role" ? roleKey(overwrite.id) : memberKey(overwrite.id);
const EVERYONE_KEY = roleKey(EVERYONE_ROLE_ID);

function parseKey(key: string): Pick<PermissionOverwrite, "type" | "id"> | undefined {
    const split = key.indexOf(":");
    const type = key.slice(0, split);
    if (split <= 0 || (type !== "role" && type !== "member")) return undefined;
    return { type, id: key.slice(split + 1) };
}

function cloneOverwrites(overwrites: readonly PermissionOverwrite[]): PermissionOverwrite[] {
    return overwrites.map((overwrite) => ({ ...overwrite, allow: [...overwrite.allow], deny: [...overwrite.deny] }));
}

/** The overrides that say something, in one order, for telling whether anything changed. */
function canonical(overwrites: readonly PermissionOverwrite[]): string {
    return JSON.stringify(
        overwrites
            .filter((overwrite) => overwrite.allow.length > 0 || overwrite.deny.length > 0)
            .map((overwrite) => [keyOf(overwrite), [...overwrite.allow].sort(), [...overwrite.deny].sort()])
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
}

/**
 * A channel's Permissions page: whether it is private and who may view it, and each role's and member's overrides.
 * Saving writes the channel's overrides, then carries them into the channel: its power levels, and for a private
 * channel who is in it.
 */
export class ChannelPermissionsViewModel
    extends BaseViewModel<ChannelPermissionsViewSnapshot, Props>
    implements ChannelPermissionsViewActions
{
    /** The overrides as saved, and with the changes not saved yet. */
    private original: PermissionOverwrite[] = [];
    private draft: PermissionOverwrite[] = [];
    private selectedKey = EVERYONE_KEY;
    private picker?: Omit<ChannelTargetPicker, "results">;
    /** Members given access by name since the last save, who are asked back even if they once left the channel. */
    private added = new Set<string>();
    private saving = false;
    private saveError?: string;
    private planTimer?: number;

    public constructor(props: Props) {
        super(props, {
            isPrivate: false,
            access: [],
            overrides: [],
            selectedKey: EVERYONE_KEY,
            groups: [],
            dirty: false,
            saving: false,
            nag: 0,
            status: { outOfDate: 0, notes: [] },
        });
        RoleStore.instance.watch(props.client);
        this.disposables.trackListener(RoleStore.instance, RoleStoreEvent.Changed, this.onRolesChanged as () => void);
        this.disposables.trackListener(props.client, RoomStateEvent.Events, this.onStateEvent as () => void);
        this.disposables.track(() => window.clearTimeout(this.planTimer));
        this.readSaved();
        this.refresh();
        this.refreshPlan();
    }

    private get me(): string {
        return this.props.client.getSafeUserId();
    }

    private get roles(): ServerRoles {
        return RoleStore.instance.rolesOf(this.props.space);
    }

    private get dirty(): boolean {
        return canonical(this.draft) !== canonical(this.original);
    }

    /** The overrides as the channel has them, written down exactly, for editing. */
    private readSaved(): void {
        const event = this.props.room.currentState.getStateEvents(CHANNEL_PERMISSIONS_EVENT_TYPE, "");
        this.original = readOverwrites(event?.getContent());
        this.draft = cloneOverwrites(this.original);
        this.added.clear();
    }

    /** Why the user may change nothing here, or undefined when they may. */
    private lockedReason(): string | undefined {
        const { room } = this.props;
        const roles = this.roles;
        const mine = roles.channelPermissions(this.me, channelOverwrites(room, roles));
        if (!roles.isOwner(this.me) && !mine.has("manage_roles")) {
            return _t("channel_permissions|locked_no_permission");
        }
        if (!room.currentState.maySendStateEvent(CHANNEL_PERMISSIONS_EVENT_TYPE, this.me)) {
            return _t("channel_permissions|locked_not_applied");
        }
        return undefined;
    }

    private onRolesChanged = (spaceId: string): void => {
        if (spaceId !== this.props.space.roomId) return;
        this.refresh();
        this.schedulePlan();
    };

    private onStateEvent = (event: MatrixEvent): void => {
        if (event.getRoomId() !== this.props.room.roomId || !CHANNEL_STATE.has(event.getType())) return;
        if (event.getType() === CHANNEL_PERMISSIONS_EVENT_TYPE && !this.saving) {
            // Someone changed the overrides: they become what changes are compared with, and the draft follows them
            // unless it has changes of its own.
            const dirty = this.dirty;
            const draft = this.draft;
            this.readSaved();
            if (dirty) this.draft = draft;
            this.refresh();
        }
        this.schedulePlan();
    };

    /** Rebuild what the page shows from the overrides being edited. */
    private refresh(): void {
        const roles = this.roles;
        const draft = this.draft;
        const everyone = draft.find((overwrite) => keyOf(overwrite) === EVERYONE_KEY);
        const isPrivate = !!everyone?.deny.includes("view_channel");
        const lockedReason = this.lockedReason();

        const overrides: ChannelTargetItem[] = [{ ...this.target(EVERYONE_KEY)!, removable: false }];
        for (const overwrite of this.sorted(draft)) {
            const key = keyOf(overwrite);
            const target = this.target(key);
            if (key !== EVERYONE_KEY && target) overrides.push({ ...target, removable: true });
        }
        if (!overrides.some((item) => item.key === this.selectedKey)) this.selectedKey = EVERYONE_KEY;

        const access: ChannelTargetItem[] = [];
        for (const overwrite of this.sorted(draft)) {
            const key = keyOf(overwrite);
            const target = this.target(key);
            if (key === EVERYONE_KEY || !target || !overwrite.allow.includes("view_channel")) continue;
            access.push({ ...target, removable: !this.wouldLockMeOut(key) });
        }

        this.snapshot.merge({
            lockedReason,
            isPrivate,
            access,
            overrides,
            selectedKey: this.selectedKey,
            groups: this.groups(roles, lockedReason !== undefined),
            picker: this.picker ? { ...this.picker, results: this.pickerResults() } : undefined,
            dirty: this.dirty,
            saving: this.saving,
            nag: 0,
            saveError: this.saveError,
        });
    }

    /** Overrides for roles from the highest, then for members by name. */
    private sorted(overwrites: readonly PermissionOverwrite[]): PermissionOverwrite[] {
        const roles = this.roles;
        const rank = (overwrite: PermissionOverwrite): number => {
            if (overwrite.type === "member") return Number.MAX_SAFE_INTEGER;
            const index = roles.roles.findIndex((role) => role.id === overwrite.id);
            return index === -1 ? Number.MAX_SAFE_INTEGER - 1 : index;
        };
        return [...overwrites].sort(
            (a, b) =>
                rank(a) - rank(b) ||
                (this.target(keyOf(a))?.name ?? "").localeCompare(this.target(keyOf(b))?.name ?? ""),
        );
    }

    /** A role or member as the page shows it, or undefined for a role that no longer exists. */
    private target(key: string): ChannelPermissionTarget | undefined {
        const parsed = parseKey(key);
        if (!parsed) return undefined;
        if (parsed.type === "role") {
            const role = this.roles.role(parsed.id);
            if (!role) return undefined;
            return parsed.id === EVERYONE_ROLE_ID
                ? { key, kind: "role", name: _t("channel_permissions|everyone") }
                : { key, kind: "role", name: role.name, colours: role.colours };
        }
        const member = this.props.space.getMember(parsed.id) ?? this.props.room.getMember(parsed.id);
        const mxc = member?.getMxcAvatarUrl();
        return {
            key,
            kind: "member",
            name: member?.name || parsed.id,
            detail: parsed.id,
            avatarUrl: mxc ? (mediaFromMxc(mxc, this.props.client).getSquareThumbnailHttp(64) ?? undefined) : undefined,
        };
    }

    /** The permissions a channel of this kind can override, each with the selected override's switch. */
    private groups(roles: ServerRoles, locked: boolean): ChannelOverrideGroup[] {
        const overwrite = this.draft.find((candidate) => keyOf(candidate) === this.selectedKey);
        const voice = roomKind(this.props.room) === "voice";
        const mine = roles.isOwner(this.me)
            ? undefined
            : roles.channelPermissions(this.me, channelOverwrites(this.props.room, roles));
        return PERMISSION_CATEGORIES.filter((category) => voice || category.id !== "voice")
            .map((category) => ({
                id: category.id,
                title: _t(category.title),
                permissions: PERMISSIONS.filter(
                    (permission) =>
                        PERMISSION_INFO[permission].channel && PERMISSION_INFO[permission].category === category.id,
                ).map((permission) => {
                    const info = PERMISSION_INFO[permission];
                    const value: OverrideValue = overwrite?.allow.includes(permission)
                        ? "allow"
                        : overwrite?.deny.includes(permission)
                          ? "deny"
                          : "inherit";
                    // As in Discord, an override can only give or take what the user may do here themselves.
                    const notHeld = !locked && !!mine && !mine.has(permission);
                    return {
                        id: permission,
                        title: _t(info.title),
                        description: _t(info.description),
                        enforcement: info.enforcement,
                        value,
                        lockedReason: notHeld ? _t("roles|lock_not_held") : undefined,
                    };
                }),
            }))
            .filter((group) => group.permissions.length > 0);
    }

    /** Roles and members matching the search that the open picker can still add. */
    private pickerResults(): ChannelPermissionTarget[] {
        const picker = this.picker;
        if (!picker) return [];
        const query = picker.query.trim().toLowerCase();
        const listed = new Set(
            this.draft
                .filter((overwrite) =>
                    picker.purpose === "access"
                        ? overwrite.allow.includes("view_channel")
                        : overwrite.allow.length > 0 || overwrite.deny.length > 0,
                )
                .map(keyOf),
        );
        if (picker.purpose === "override") listed.add(this.selectedKey);
        const matches = (text: string): boolean => !query || text.toLowerCase().includes(query);
        const results: ChannelPermissionTarget[] = [];
        for (const role of this.roles.roles) {
            const key = roleKey(role.id);
            if (!listed.has(key) && matches(role.name)) results.push(this.target(key)!);
        }
        const members = this.props.space
            .getJoinedMembers()
            .filter((member) => !listed.has(memberKey(member.userId)))
            .filter((member) => matches(member.name) || matches(member.userId))
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const member of members) results.push(this.target(memberKey(member.userId))!);
        return results.slice(0, MAX_RESULTS);
    }

    /** Whether taking access away from a role or member would leave the user unable to view the channel. */
    private wouldLockMeOut(key: string): boolean {
        const roles = this.roles;
        const without = this.draft.map((overwrite) =>
            keyOf(overwrite) === key
                ? { ...overwrite, allow: overwrite.allow.filter((permission) => permission !== "view_channel") }
                : overwrite,
        );
        return (
            roles.canViewChannel(this.me, roles.trustedOverwrites(this.draft, this.me)) &&
            !roles.canViewChannel(this.me, roles.trustedOverwrites(without, this.me))
        );
    }

    /** Change one override of the draft, creating it if need be. */
    private editOverwrite(key: string, change: (overwrite: PermissionOverwrite) => void): void {
        const parsed = parseKey(key);
        if (!parsed || this.lockedReason()) return;
        let overwrite = this.draft.find((candidate) => keyOf(candidate) === key);
        if (!overwrite) {
            overwrite = { ...parsed, allow: [], deny: [] };
            this.draft.push(overwrite);
        }
        change(overwrite);
        this.saveError = undefined;
    }

    private schedulePlan(): void {
        window.clearTimeout(this.planTimer);
        this.planTimer = window.setTimeout(() => this.refreshPlan(), 300);
    }

    /** Whether the channel matches its overrides, and what Matrix can't carry out. */
    private refreshPlan(): void {
        if (this.isDisposed) return;
        const plan = planServerRoles(this.props.client, this.props.space, this.roles).filter(
            ({ room }) => room === this.props.room,
        );
        const status = this.getSnapshot().status;
        this.snapshot.merge({
            status: { ...status, outOfDate: plan.filter(needsWrite).length, notes: roleNotes(plan) },
        });
    }

    public setPrivate = (isPrivate: boolean): void => {
        this.editOverwrite(EVERYONE_KEY, (everyone) => {
            everyone.allow = everyone.allow.filter((permission) => permission !== "view_channel");
            everyone.deny = everyone.deny.filter((permission) => permission !== "view_channel");
            if (isPrivate) everyone.deny.push("view_channel");
        });
        // Whoever makes a channel private keeps seeing it, as Discord does.
        const roles = this.roles;
        if (isPrivate && !roles.canViewChannel(this.me, roles.trustedOverwrites(this.draft, this.me))) {
            this.editOverwrite(memberKey(this.me), (mine) => {
                mine.deny = mine.deny.filter((permission) => permission !== "view_channel");
                if (!mine.allow.includes("view_channel")) mine.allow.push("view_channel");
            });
        }
        this.refresh();
    };

    public openPicker = (purpose: ChannelTargetPicker["purpose"]): void => {
        if (this.lockedReason()) return;
        this.picker = { purpose, query: "" };
        this.refresh();
    };

    public closePicker = (): void => {
        this.picker = undefined;
        this.refresh();
    };

    public setPickerQuery = (query: string): void => {
        if (!this.picker) return;
        this.picker = { ...this.picker, query };
        this.refresh();
    };

    public pick = (key: string): void => {
        const picker = this.picker;
        if (!picker || !parseKey(key)) return;
        if (picker.purpose === "access") {
            this.editOverwrite(key, (overwrite) => {
                overwrite.deny = overwrite.deny.filter((permission) => permission !== "view_channel");
                if (!overwrite.allow.includes("view_channel")) overwrite.allow.push("view_channel");
            });
            const parsed = parseKey(key)!;
            if (parsed.type === "member") this.added.add(parsed.id);
        } else {
            this.editOverwrite(key, () => {});
            this.selectedKey = key;
        }
        this.picker = undefined;
        this.refresh();
    };

    public removeAccess = (key: string): void => {
        if (this.wouldLockMeOut(key)) return;
        this.editOverwrite(key, (overwrite) => {
            overwrite.allow = overwrite.allow.filter((permission) => permission !== "view_channel");
        });
        this.refresh();
    };

    public selectOverride = (key: string): void => {
        this.selectedKey = key;
        this.refresh();
    };

    public removeOverride = (key: string): void => {
        if (key === EVERYONE_KEY || this.lockedReason()) return;
        this.draft = this.draft.filter((overwrite) => keyOf(overwrite) !== key);
        if (this.selectedKey === key) this.selectedKey = EVERYONE_KEY;
        this.refresh();
    };

    public setOverride = (permission: string, value: OverrideValue): void => {
        if (!PERMISSIONS.includes(permission as Permission) || !PERMISSION_INFO[permission as Permission].channel) {
            return;
        }
        const roles = this.roles;
        const p = permission as Permission;
        if (
            !roles.isOwner(this.me) &&
            !roles.channelPermissions(this.me, channelOverwrites(this.props.room, roles)).has(p)
        ) {
            return;
        }
        this.editOverwrite(this.selectedKey, (overwrite) => {
            overwrite.allow = overwrite.allow.filter((candidate) => candidate !== p);
            overwrite.deny = overwrite.deny.filter((candidate) => candidate !== p);
            if (value === "allow") overwrite.allow.push(p);
            if (value === "deny") overwrite.deny.push(p);
        });
        this.refresh();
    };

    public reset = (): void => {
        this.draft = cloneOverwrites(this.original);
        this.added.clear();
        this.saveError = undefined;
        this.refresh();
    };

    public save = (): void => {
        if (this.saving || !this.dirty || this.lockedReason()) return;
        const { client, space, room } = this.props;
        const overwrites = cloneOverwrites(this.draft);
        // Overrides only allow what their last writer could grant, so saving them as someone who can grant less would
        // quietly take away what an owner allowed here.
        const trusted = this.roles.trustedOverwrites(overwrites, this.me);
        const wouldDrop = overwrites.some((overwrite, index) => overwrite.allow.length !== trusted[index].allow.length);
        if (wouldDrop) {
            this.saveError = _t("channel_permissions|error_would_drop");
            this.refresh();
            return;
        }
        const added = new Set(this.added);
        this.saving = true;
        this.saveError = undefined;
        this.refresh();
        const status = (): ChannelPermissionsViewSnapshot["status"] => this.getSnapshot().status;
        const run = async (): Promise<void> => {
            try {
                const result = await setChannelOverwrites(
                    client,
                    space,
                    room,
                    overwrites,
                    added,
                    (progress) => {
                        if (!this.isDisposed) this.snapshot.merge({ status: { ...status(), progress } });
                    },
                    () => {
                        // Saved: the overrides are now what changes are compared with, while the channel follows.
                        this.original = cloneOverwrites(overwrites);
                        this.added.clear();
                        this.saving = false;
                        if (!this.isDisposed) this.refresh();
                    },
                );
                if (this.isDisposed) return;
                const failed = result.failed.length;
                this.snapshot.merge({
                    status: {
                        ...status(),
                        progress: undefined,
                        error: failed > 0 ? _t("roles|error_apply", { count: failed }) : undefined,
                    },
                });
            } catch (error) {
                logger.warn(`Could not save the permissions of ${room.roomId}`, error);
                if (this.isDisposed) return;
                if (this.saving) this.saveError = _t("channel_permissions|error_save");
                this.snapshot.merge({ status: { ...status(), progress: undefined } });
            } finally {
                this.saving = false;
                if (!this.isDisposed) {
                    this.refresh();
                    this.schedulePlan();
                }
            }
        };
        void run();
    };

    public applyNow = (): void => {
        const { client, space } = this.props;
        const status = (): ChannelPermissionsViewSnapshot["status"] => this.getSnapshot().status;
        void applyServerRoles(client, space, undefined, (progress) => {
            if (!this.isDisposed) this.snapshot.merge({ status: { ...status(), progress } });
        })
            .then(
                (result) =>
                    result.failed.length > 0 ? _t("roles|error_apply", { count: result.failed.length }) : undefined,
                (error) => {
                    logger.warn("Could not apply the server's roles", error);
                    return _t("roles|error_apply", { count: 1 });
                },
            )
            .then((error) => {
                if (this.isDisposed) return;
                this.snapshot.merge({ status: { ...status(), progress: undefined, error } });
                this.schedulePlan();
            });
    };
}
