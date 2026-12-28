import {
    BaseViewModel,
    type RoleEditorSnapshot,
    type RoleListItem,
    type RoleMemberItem,
    type RolePermissionGroup,
    type RoleStyle,
    type ServerRolesViewActions,
    type ServerRolesViewSnapshot,
} from "@element-hq/web-shared-components";
import { EventType, type MatrixClient, type MatrixEvent, type Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { mediaFromMxc } from "../../customisations/Media";
import {
    CHANNEL_PERMISSIONS_EVENT_TYPE,
    DEFAULT_GRADIENT,
    EVERYONE_ROLE_ID,
    HOLOGRAPHIC_COLOURS,
    MAX_ROLES,
    ROLE_NAME_MAX_LENGTH,
    colourStyle,
    readColour,
    type Role,
    type RoleColours,
    type RoleIcon,
} from "../../roles/roleEvents";
import { PERMISSION_CATEGORIES, PERMISSION_INFO, PERMISSIONS, type Permission } from "../../roles/permissions";
import { readServerRoles, RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { type ServerRoles } from "../../roles/ServerRoles";
import {
    applyServerRoles,
    deleteRole,
    movedRole,
    newRole,
    needsWrite,
    planServerRoles,
    moveRoles,
    movesKeepPermissions,
    placeRole,
    proposeRoleSetup,
    saveRole,
    setRoleHeld,
    writeRoleSetup,
    waitForStateEcho,
    type ApplyResult,
} from "../../roles/applyRoles";
import { roomsOfServer } from "../../utils/serverNickname";
import { roleNotes } from "./roleNotes";
import { showChannelSeenByViewedRoles, ViewAsRoleStore } from "../../roles/ViewAsRoleStore";

interface Props {
    client: MatrixClient;
    space: Room;
    /** Closes the server's settings, as viewing the server as a role does. */
    closeSettings?: () => void;
}

/** The largest role icon accepted, as Discord: small images keep member lists light. */
export const ROLE_ICON_MAX_BYTES = 256 * 1024;

/** How many people the member search offers at most. */
const MAX_CANDIDATES = 20;

/** State in other rooms of the server that changes whether their levels match the roles. */
const PLAN_STATE = new Set<string>([
    EventType.RoomPowerLevels,
    EventType.RoomEncryption,
    EventType.SpaceChild,
    EventType.RoomJoinRules,
    CHANNEL_PERMISSIONS_EVENT_TYPE,
]);

/** The permissions a role can grant: the rest are only set channel by channel. */
const ROLE_PERMISSIONS = PERMISSIONS.filter((permission) => !PERMISSION_INFO[permission].channelOnly);

/** A copy of a role that can be changed without touching the original. */
function cloneRole(role: Role): Role {
    return {
        ...role,
        colours: role.colours ? { ...role.colours } : undefined,
        icon: role.icon ? { ...role.icon } : undefined,
        permissions: new Set(role.permissions),
        unknownPermissions: [...role.unknownPermissions],
    };
}

function sameColours(a?: RoleColours, b?: RoleColours): boolean {
    return a?.primary === b?.primary && a?.secondary === b?.secondary && a?.tertiary === b?.tertiary;
}

function sameIcon(a?: RoleIcon, b?: RoleIcon): boolean {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function samePermissions(a: ReadonlySet<Permission>, b: ReadonlySet<Permission>): boolean {
    return a.size === b.size && [...a].every((permission) => b.has(permission));
}

/**
 * The Roles page of a server's settings: the roles in rank order, and an editor for one role at a time. Saving a
 * role writes its event, then carries the roles into every room of the server as Matrix power levels.
 */
export class ServerRolesViewModel
    extends BaseViewModel<ServerRolesViewSnapshot, Props>
    implements ServerRolesViewActions
{
    /** The role being edited as it was opened, and with the changes not saved yet. */
    private original?: Role;
    private draft?: Role;
    private tab: RoleEditorSnapshot["tab"] = "display";
    private permissionQuery = "";
    private memberQuery = "";
    private nag = 0;
    private saving = false;
    private editorError?: string;
    /** Writes to the rooms run one after another, so two saves never race to set the same levels. */
    private applying: Promise<void> = Promise.resolve();
    private planTimer?: number;

    public constructor(props: Props) {
        super(props, {
            canManage: false,
            canSetUp: false,
            setupSummary: [],
            query: "",
            roles: [],
            memberCount: 0,
            status: { outOfDate: 0, notes: [] },
            busy: false,
        });
        RoleStore.instance.watch(props.client);
        this.disposables.trackListener(RoleStore.instance, RoleStoreEvent.Changed, this.onRolesChanged as () => void);
        this.disposables.trackListener(props.client, RoomStateEvent.Events, this.onStateEvent as () => void);
        this.disposables.trackListener(props.client, RoomStateEvent.Members, this.onMembers as () => void);
        this.disposables.track(() => window.clearTimeout(this.planTimer));
        this.refresh();
        this.refreshPlan();
    }

    private get me(): string {
        return this.props.client.getSafeUserId();
    }

    private get roles(): ServerRoles {
        return RoleStore.instance.rolesOf(this.props.space);
    }

    /** Whether the server's roles have been set up, so its levels follow them. */
    private get rolesInUse(): boolean {
        return this.roles.isSetUp;
    }

    private get canManage(): boolean {
        const roles = this.roles;
        return roles.isOwner(this.me) || roles.serverPermissions(this.me).has("manage_roles");
    }

    private onRolesChanged = (roomId: string): void => {
        if (roomId !== this.props.space.roomId) return;
        // Someone else may have changed the role being edited; the editor keeps the unsaved changes but takes the new
        // version as what they are compared with, as long as it still exists.
        if (this.original && !this.saving) {
            const current = this.roles.role(this.original.id);
            if (!current) {
                // The role was deleted, here or by someone else.
                this.original = undefined;
                this.draft = undefined;
            } else if (!this.dirty) {
                this.original = current;
                this.draft = cloneRole(current);
            } else {
                this.original = current;
            }
        }
        this.refresh();
        this.schedulePlan();
    };

    private onStateEvent = (event: MatrixEvent): void => {
        if (!PLAN_STATE.has(event.getType())) return;
        const roomId = event.getRoomId();
        if (!roomId) return;
        if (
            roomId === this.props.space.roomId ||
            roomsOfServer(this.props.client, this.props.space).some((r) => r.roomId === roomId)
        ) {
            this.schedulePlan();
        }
    };

    private onMembers = (_event: MatrixEvent, state: { roomId: string }): void => {
        if (state.roomId === this.props.space.roomId) this.refresh();
    };

    private get dirty(): boolean {
        const { draft, original } = this;
        if (!draft || !original) return false;
        return (
            draft.name !== original.name ||
            draft.hoist !== original.hoist ||
            draft.mentionable !== original.mentionable ||
            !sameColours(draft.colours, original.colours) ||
            !sameIcon(draft.icon, original.icon) ||
            !samePermissions(draft.permissions, original.permissions)
        );
    }

    /** Rebuild what the page shows from the roles and the editor. */
    private refresh(): void {
        const roles = this.roles;
        const canManage = this.canManage;
        const canSetUp = canManage && !this.rolesInUse;
        this.snapshot.merge({
            canManage,
            canSetUp,
            setupSummary: canSetUp ? this.setupSummary(roles) : [],
            roles: roles.roles.map((role) => this.listItem(roles, role)),
            memberCount: this.props.space.getJoinedMemberCount(),
            editor: this.buildEditor(),
        });
    }

    private listItem(roles: ServerRoles, role: Role): RoleListItem {
        return {
            id: role.id,
            name: role.name,
            colours: role.colours,
            icon: this.iconValue(role.icon),
            memberCount: roles.membersOf(role.id).length,
            editable: roles.canManageRole(this.me, role),
            viewable: this.rolesInUse && roles.canViewServerAs(this.me, role),
        };
    }

    private iconValue(icon?: RoleIcon): RoleListItem["icon"] {
        if (!icon) return undefined;
        if ("emoji" in icon) return { emoji: icon.emoji };
        const url = mediaFromMxc(icon.mxc, this.props.client).getSquareThumbnailHttp(64);
        return url ? { url } : undefined;
    }

    private setupSummary(roles: ServerRoles): string[] {
        const setup = proposeRoleSetup(this.props.client, this.props.space, roles);
        return [
            ...setup.roles.map(({ role, members }) =>
                _t("roles|setup_role", { name: role.name, count: members.length }),
            ),
            _t("roles|setup_everyone"),
        ];
    }

    private member(userId: string, removable: boolean): RoleMemberItem {
        const member = this.props.space.getMember(userId);
        const mxc = member?.getMxcAvatarUrl();
        return {
            userId,
            name: member?.name || userId,
            avatarUrl: mxc ? (mediaFromMxc(mxc, this.props.client).getSquareThumbnailHttp(64) ?? undefined) : undefined,
            removable,
        };
    }

    private buildEditor(): RoleEditorSnapshot | undefined {
        const { draft, original } = this;
        if (!draft || !original) return undefined;
        const roles = this.roles;
        const me = this.me;
        const isEveryone = draft.id === EVERYONE_ROLE_ID;
        // What may be changed is judged on the role as saved: its rank and who holds what change only once saved.
        const canEdit = roles.canEditRole(me, original);
        const lockedReason = canEdit
            ? undefined
            : roles.isOwner(me) || roles.serverPermissions(me).has("manage_roles")
              ? _t("roles|locked_above")
              : _t("roles|locked_no_permission");

        const permissionGroups: RolePermissionGroup[] = PERMISSION_CATEGORIES.map((category) => ({
            id: category.id,
            title: _t(category.title),
            permissions: ROLE_PERMISSIONS.filter(
                (permission) => PERMISSION_INFO[permission].category === category.id,
            ).map((permission) => {
                const info = PERMISSION_INFO[permission];
                const lock = canEdit ? roles.permissionLock(me, draft, permission) : undefined;
                return {
                    id: permission,
                    title: _t(info.title),
                    description: _t(info.description),
                    enabled: draft.permissions.has(permission),
                    enforcement: info.enforcement,
                    elevated: !!info.elevated,
                    lockedReason:
                        lock === "not_held"
                            ? _t("roles|lock_not_held")
                            : lock === "self_lockout"
                              ? _t("roles|lock_self_lockout")
                              : undefined,
                    unconfirmed: !!original.unconfirmed?.has(permission) && !draft.permissions.has(permission),
                };
            }),
        }));

        const canManageMembers = !isEveryone && roles.canManageRole(me, original);
        const holders = isEveryone ? [] : roles.membersOf(draft.id);
        const query = this.memberQuery.trim().toLowerCase();
        const candidates =
            canManageMembers && query
                ? this.props.space
                      .getJoinedMembers()
                      .filter(
                          (member) =>
                              !holders.includes(member.userId) &&
                              (member.name.toLowerCase().includes(query) ||
                                  member.userId.toLowerCase().includes(query)),
                      )
                      .slice(0, MAX_CANDIDATES)
                      .map((member) => this.member(member.userId, false))
                : [];

        return {
            roleId: draft.id,
            isEveryone,
            tab: isEveryone ? "permissions" : this.tab,
            lockedReason,
            name: draft.name,
            style: colourStyle(draft.colours),
            colours: draft.colours,
            icon: this.iconValue(draft.icon),
            hoist: draft.hoist,
            mentionable: draft.mentionable,
            canUploadIcon: true,
            permissionQuery: this.permissionQuery,
            permissionGroups,
            hasPermissions: draft.permissions.size > 0,
            members: holders.map((userId) => this.member(userId, canManageMembers)),
            memberQuery: this.memberQuery,
            candidates,
            canManageMembers,
            viewable: this.rolesInUse && roles.canViewServerAs(this.me, original),
            dirty: this.dirty,
            saving: this.saving,
            nag: this.nag,
            error: this.editorError,
        };
    }

    private updateEditor(): void {
        this.snapshot.merge({ editor: this.buildEditor() });
    }

    /** Change the role being edited, if it may be edited. */
    private edit(change: (role: Role) => void): void {
        if (!this.draft || !this.original || !this.roles.canEditRole(this.me, this.original)) return;
        change(this.draft);
        this.editorError = undefined;
        this.updateEditor();
    }

    private schedulePlan(): void {
        window.clearTimeout(this.planTimer);
        // Many events arrive together after a save; checking the rooms once they settle is enough.
        this.planTimer = window.setTimeout(() => this.refreshPlan(), 500);
    }

    /** Check which rooms' levels don't match the roles, and note where Matrix can only approximate them. */
    private refreshPlan(): void {
        if (this.isDisposed || this.getSnapshot().status.progress) return;
        if (!this.canManage || !this.rolesInUse) {
            this.snapshot.merge({ status: { ...this.getSnapshot().status, outOfDate: 0, notes: [] } });
            return;
        }
        const plans = planServerRoles(this.props.client, this.props.space, this.roles);
        this.snapshot.merge({
            status: {
                ...this.getSnapshot().status,
                outOfDate: plans.filter(needsWrite).length,
                notes: roleNotes(plans),
            },
        });
    }

    /**
     * After writing role state, carry the roles into the server's rooms, also when the settings were closed meanwhile.
     * `preview` is what the roles become with the write, used only if it doesn't come back in time.
     */
    private async afterWrite(eventId: string, preview: () => ServerRoles): Promise<void> {
        const echoed = await waitForStateEcho(this.props.client, this.props.space, eventId);
        await this.apply(echoed ? undefined : preview());
    }

    /** Write the levels of every room whose levels don't match the roles. */
    private apply(roles?: ServerRoles): Promise<void> {
        const run = async (): Promise<void> => {
            const status = (): ServerRolesViewSnapshot["status"] => this.getSnapshot().status;
            if (!this.isDisposed) {
                this.snapshot.merge({
                    status: { ...status(), error: undefined, progress: { done: 0, total: 0, waiting: false } },
                });
            }
            let result: ApplyResult | undefined;
            try {
                result = await applyServerRoles(
                    this.props.client,
                    this.props.space,
                    roles ?? this.roles,
                    (progress) => {
                        if (!this.isDisposed) this.snapshot.merge({ status: { ...status(), progress } });
                    },
                );
            } catch (error) {
                logger.warn("Could not apply the server's roles", error);
            }
            if (this.isDisposed) return;
            const failed = result ? result.failed.length : 1;
            this.snapshot.merge({
                status: {
                    ...status(),
                    progress: undefined,
                    error: failed > 0 ? _t("roles|error_apply", { count: failed }) : undefined,
                },
            });
            this.schedulePlan();
        };
        this.applying = this.applying.then(run, run);
        return this.applying;
    }

    /** Run a change to the roles, showing an error if the homeserver refuses it. */
    private async write(action: () => Promise<void>): Promise<void> {
        this.snapshot.merge({ busy: true, status: { ...this.getSnapshot().status, error: undefined } });
        try {
            await action();
        } catch (error) {
            logger.warn("Could not change the server's roles", error);
            if (!this.isDisposed) {
                this.snapshot.merge({ status: { ...this.getSnapshot().status, error: _t("roles|error_write") } });
            }
        } finally {
            if (!this.isDisposed) this.snapshot.merge({ busy: false });
        }
    }

    private open(role: Role): void {
        this.original = role;
        this.draft = cloneRole(role);
        this.tab = role.id === EVERYONE_ROLE_ID ? "permissions" : "display";
        this.permissionQuery = "";
        this.memberQuery = "";
        this.editorError = undefined;
        this.updateEditor();
    }

    public setQuery = (query: string): void => {
        this.snapshot.merge({ query });
    };

    public setUpRoles = (): void => {
        if (!this.getSnapshot().canSetUp) return;
        const { client, space } = this.props;
        void this.write(async () => {
            await writeRoleSetup(client, space, proposeRoleSetup(client, space, this.roles));
            // The roles take effect once the events come back; until then the store still reads none.
            await new Promise<void>((resolve) => {
                const check = (): void => {
                    if (this.rolesInUse || this.isDisposed) {
                        RoleStore.instance.off(RoleStoreEvent.Changed, check);
                        resolve();
                    }
                };
                RoleStore.instance.on(RoleStoreEvent.Changed, check);
                check();
            });
            // Closed before they came back: without them, applying would give everyone the defaults.
            if (!this.rolesInUse) return;
            await this.apply();
        });
    };

    public createRole = (): void => {
        if (!this.canManage) return;
        if (this.dirty) {
            this.nagUnsaved();
            return;
        }
        const roles = this.roles;
        if (roles.roles.length >= MAX_ROLES) {
            this.snapshot.merge({ status: { ...this.getSnapshot().status, error: _t("roles|error_too_many") } });
            return;
        }
        const role = newRole(roles, _t("roles|new_role"), this.me);
        const moves = this.placeNew(roles, role, undefined);
        if (!moves) return;
        void this.write(async () => {
            await this.writeNew(role, moves, () => {
                if (!this.isDisposed) this.open(this.roles.role(role.id) ?? role);
            });
        });
    };

    public openRole = (roleId: string): void => {
        if (this.draft?.id === roleId) return;
        if (this.dirty) {
            this.nagUnsaved();
            return;
        }
        const role = this.roles.role(roleId);
        if (role) this.open(role);
    };

    public closeEditor = (): void => {
        if (this.dirty) {
            this.nagUnsaved();
            return;
        }
        this.original = undefined;
        this.draft = undefined;
        this.editorError = undefined;
        this.snapshot.merge({ editor: undefined });
    };

    private nagUnsaved(): void {
        this.nag++;
        this.updateEditor();
    }

    public duplicateRole = (roleId: string): void => {
        const roles = this.roles;
        const role = roles.role(roleId);
        if (!role || role.id === EVERYONE_ROLE_ID || !this.canManage) return;
        if (roles.roles.length >= MAX_ROLES) {
            this.snapshot.merge({ status: { ...this.getSnapshot().status, error: _t("roles|error_too_many") } });
            return;
        }
        const name = _t("roles|copy_name", { name: role.name }).slice(0, ROLE_NAME_MAX_LENGTH);
        const copy = newRole(roles, name, this.me, role);
        // The copy goes just above the role, unless that would be a role the editor can't manage: then at the bottom.
        const moves = this.placeNew(roles, copy, roles.canManageRole(this.me, role) ? role.id : undefined);
        if (!moves) return;
        void this.write(async () => {
            await this.writeNew(copy, moves);
        });
    };

    /**
     * Where a new role goes, just above `aboveOf`, or above the everyone role without it, and which roles move to make
     * room. Shows an error and gives undefined when the editor can't make room.
     */
    private placeNew(roles: ServerRoles, role: Role, aboveOf: string | undefined): Map<string, number> | undefined {
        const order = roles.roles.map((r) => r.id);
        const index = aboveOf ? order.indexOf(aboveOf) : -1;
        order.splice(index < 0 ? order.length : index, 0, role.id);
        const moves = placeRole(roles, order, role.id, this.me);
        if (moves && movesKeepPermissions(this.props.space, moves, this.me)) return moves;
        this.snapshot.merge({ status: { ...this.getSnapshot().status, error: _t("roles|error_no_room") } });
        return undefined;
    }

    /**
     * Make room for a new role, then write it at its place. `onWritten` is called once it is, before the rooms are
     * brought in line. Nobody holds the new role, so they only need it when other roles moved: that can change whose
     * grants count, even with the roles in the same order.
     */
    private async writeNew(role: Role, moves: ReadonlyMap<string, number>, onWritten?: () => void): Promise<void> {
        const { client, space } = this.props;
        const others = new Map([...moves].filter(([id]) => id !== role.id));
        const { written, eventId, error } = await moveRoles(client, space, others);
        try {
            if (error) throw error;
            role.position = moves.get(role.id)!;
            await saveRole(client, space, role);
            onWritten?.();
        } finally {
            if (eventId) await this.afterWrite(eventId, () => readServerRoles(space, written));
        }
    }

    public deleteRole = (roleId: string): void => {
        const roles = this.roles;
        const role = roles.role(roleId);
        if (!role || !roles.canManageRole(this.me, role)) return;
        void this.write(async () => {
            const eventId = await deleteRole(this.props.client, this.props.space, roleId);
            if (this.draft?.id === roleId) {
                this.original = undefined;
                this.draft = undefined;
                this.snapshot.merge({ editor: undefined });
            }
            await this.afterWrite(eventId, () => roles.withoutRole(roleId));
        });
    };

    public reorderRoles = (order: string[]): void => {
        const roles = this.roles;
        const before = roles.roles.map((role) => role.id);
        const moved = movedRole(before, order);
        const role = moved ? roles.role(moved) : undefined;
        if (!role || !roles.canManageRole(this.me, role)) return;
        const moves = placeRole(roles, order, role.id, this.me);
        // Nobody but an owner may lift a role to or above their own highest role.
        const mine = roles.highestRole(this.me);
        if (!roles.isOwner(this.me) && (!mine || !moves || moves.get(role.id)! >= mine.position)) {
            this.snapshot.merge({ status: { ...this.getSnapshot().status, error: _t("roles|error_above_own") } });
            return;
        }
        if (!moves || !movesKeepPermissions(this.props.space, moves, this.me)) {
            this.snapshot.merge({
                status: { ...this.getSnapshot().status, error: _t("roles|error_move_permissions") },
            });
            return;
        }
        void this.write(async () => {
            const { written, eventId, error } = await moveRoles(this.props.client, this.props.space, moves);
            // Even when a move was refused, the rooms follow the ones that went through.
            if (eventId) await this.afterWrite(eventId, () => readServerRoles(this.props.space, written));
            if (error) throw error;
        });
    };

    public viewAsRole = (roleId: string): void => {
        const { client, space } = this.props;
        const role = this.roles.role(roleId);
        if (!role || !this.rolesInUse || !this.roles.canViewServerAs(this.me, role)) return;
        // As on Discord, settings don't close on unsaved changes.
        if (this.dirty) {
            this.nagUnsaved();
            return;
        }
        ViewAsRoleStore.instance.start(space.roomId, roleId === EVERYONE_ROLE_ID ? [] : [roleId]);
        this.props.closeSettings?.();
        showChannelSeenByViewedRoles(client, space, true);
    };

    public applyNow = (): void => {
        if (this.canManage && this.rolesInUse) void this.apply();
    };

    public setTab = (tab: RoleEditorSnapshot["tab"]): void => {
        this.tab = tab;
        this.updateEditor();
    };

    public setName = (name: string): void => {
        this.edit((role) => {
            role.name = name.slice(0, ROLE_NAME_MAX_LENGTH);
        });
    };

    public setStyle = (style: RoleStyle): void => {
        this.edit((role) => {
            const current = colourStyle(role.colours);
            if (current === style) return;
            if (style === "holographic") role.colours = { ...HOLOGRAPHIC_COLOURS };
            else if (style === "gradient") role.colours = { ...DEFAULT_GRADIENT };
            // A solid role keeps the first colour of a gradient, but not the fixed holographic blend.
            else role.colours = current === "gradient" && role.colours ? { primary: role.colours.primary } : undefined;
        });
    };

    public setColour = (index: 0 | 1, colour: string | undefined): void => {
        this.edit((role) => {
            const value = colour === undefined ? undefined : readColour(colour);
            if (colour !== undefined && !value) return;
            if (index === 0) {
                if (!value) role.colours = undefined;
                else role.colours = { ...role.colours, primary: value };
            } else if (role.colours?.secondary && value) {
                role.colours = { primary: role.colours.primary, secondary: value };
            }
        });
    };

    public setGradient = (colours: { primary: string; secondary?: string }): void => {
        const primary = readColour(colours.primary);
        const secondary = readColour(colours.secondary);
        if (!primary || !secondary) return;
        this.edit((role) => {
            role.colours = { primary, secondary };
        });
    };

    public setEmojiIcon = (emoji: string | undefined): void => {
        this.edit((role) => {
            role.icon = emoji ? { emoji } : undefined;
        });
    };

    public uploadIcon = (file: File): void => {
        if (!this.draft) return;
        if (!file.type.startsWith("image/")) {
            this.editorError = _t("roles|error_icon_type");
            this.updateEditor();
            return;
        }
        if (file.size > ROLE_ICON_MAX_BYTES) {
            this.editorError = _t("roles|error_icon_size");
            this.updateEditor();
            return;
        }
        const roleId = this.draft.id;
        this.saving = true;
        this.updateEditor();
        void (async (): Promise<void> => {
            try {
                const { content_uri: mxc } = await this.props.client.uploadContent(file);
                if (this.draft?.id === roleId) {
                    this.edit((role) => {
                        role.icon = { mxc };
                    });
                }
            } catch (error) {
                logger.warn("Could not upload a role icon", error);
                this.editorError = _t("roles|error_icon_upload");
            } finally {
                this.saving = false;
                if (!this.isDisposed) this.updateEditor();
            }
        })();
    };

    public setHoist = (hoist: boolean): void => {
        this.edit((role) => {
            role.hoist = hoist;
        });
    };

    public setMentionable = (mentionable: boolean): void => {
        this.edit((role) => {
            role.mentionable = mentionable;
        });
    };

    public setPermissionQuery = (query: string): void => {
        this.permissionQuery = query;
        this.updateEditor();
    };

    public togglePermission = (permission: string, enabled: boolean): void => {
        const draft = this.draft;
        if (!draft || !ROLE_PERMISSIONS.includes(permission as Permission)) return;
        if (this.roles.permissionLock(this.me, draft, permission as Permission)) return;
        this.edit((role) => {
            if (enabled) role.permissions.add(permission as Permission);
            else role.permissions.delete(permission as Permission);
        });
    };

    public clearPermissions = (): void => {
        const draft = this.draft;
        if (!draft) return;
        // Only what the editor may switch off: permissions they lack, or would lose, stay.
        const removable = [...draft.permissions].filter((p) => !this.roles.permissionLock(this.me, draft, p));
        this.edit((role) => {
            for (const permission of removable) role.permissions.delete(permission);
        });
    };

    public setMemberQuery = (query: string): void => {
        this.memberQuery = query;
        this.updateEditor();
    };

    private setHeld(userId: string, held: boolean): void {
        const roles = this.roles;
        const role = this.original ? roles.role(this.original.id) : undefined;
        if (!role || !roles.canManageRole(this.me, role)) return;
        const current = roles.rolesOf(userId).map((r) => r.id);
        const next = held ? [...current, role.id] : current.filter((id) => id !== role.id);
        void this.write(async () => {
            const eventId = await setRoleHeld(this.props.client, this.props.space, role.id, userId, held);
            await this.afterWrite(eventId, () => roles.withMemberRoles(userId, next));
        });
    }

    public addMember = (userId: string): void => {
        this.setHeld(userId, true);
    };

    public removeMember = (userId: string): void => {
        this.setHeld(userId, false);
    };

    public save = (): void => {
        const draft = this.draft;
        if (!draft || this.saving || !this.dirty) return;
        const name = draft.name.trim();
        if (draft.id !== EVERYONE_ROLE_ID && !name) {
            this.editorError = _t("roles|error_name_required");
            this.updateEditor();
            return;
        }
        const saved = cloneRole({ ...draft, name: draft.id === EVERYONE_ROLE_ID ? draft.name : name });
        const before = this.roles;
        this.saving = true;
        this.editorError = undefined;
        this.updateEditor();
        void (async (): Promise<void> => {
            try {
                const eventId = await saveRole(this.props.client, this.props.space, saved);
                if (!this.isDisposed) {
                    if (this.draft?.id === saved.id) {
                        this.original = saved;
                        this.draft = cloneRole(saved);
                    }
                    this.saving = false;
                    this.updateEditor();
                }
                await this.afterWrite(eventId, () => before.withRole(saved));
            } catch (error) {
                logger.warn("Could not save a role", error);
                this.editorError = _t("roles|error_save");
            } finally {
                this.saving = false;
                if (!this.isDisposed) this.updateEditor();
            }
        })();
    };

    public reset = (): void => {
        if (!this.original) return;
        this.draft = cloneRole(this.original);
        this.editorError = undefined;
        this.updateEditor();
    };
}
