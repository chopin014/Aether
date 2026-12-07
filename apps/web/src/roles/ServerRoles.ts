/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    compareRoles,
    DEFAULT_ROLE_COLOUR,
    EVERYONE_ROLE_ID,
    type PermissionOverwrite,
    readRole,
    type Role,
} from "./roleEvents";
import { ALL_PERMISSIONS, DEFAULT_EVERYONE_PERMISSIONS, type Permission } from "./permissions";

/** A role event as it stands in the server's state. */
export interface RoleEventInput {
    id: string;
    content: unknown;
    sender?: string;
}

/** A role given to a member, as it stands in the server's state. */
export interface RoleGrantInput {
    roleId: string;
    userId: string;
    sender?: string;
}

/** A member's timeout, as it stands in the server's state. */
export interface TimeoutInput {
    userId: string;
    /** When it ends, in milliseconds since the epoch. */
    until: number;
    sender?: string;
}

/**
 * Someone with no roles and no overrides of their own, for asking what the everyone role and a channel's overrides
 * allow by themselves. No user ID can take this form.
 */
export const ANY_MEMBER = "\u0000everyone";

/** What a server's roles are read from. */
export interface ServerRolesInput {
    roles: RoleEventInput[];
    grants: RoleGrantInput[];
    /** Members' timeouts, including ones already over. */
    timeouts?: TimeoutInput[];
    /**
     * The server's owners: the people Matrix itself puts above everything (the Space's creators where they outrank
     * everyone, and everyone at the owner level). They have every permission and are trusted, as Discord's owner is.
     */
    owners: ReadonlySet<string>;
}

/**
 * A server's roles and who holds them, as every Aether app sees them.
 *
 * The role events are state that anyone with the power to send them can write, so they are not taken at their word:
 * a role's permissions only count up to what its last editor could grant, and a role only counts for a member when
 * whoever gave it could give it. Trust starts from the owners, whom Matrix itself puts in charge, and spreads from
 * them, the way Discord's server checks each change. Without this, a moderator allowed to manage roles could give
 * themselves Administrator, and the next admin whose app applies the roles would carry it out.
 */
export class ServerRoles {
    /** The roles from the highest to the lowest, without the everyone role. */
    public readonly roles: readonly Role[];
    /** The role every member has. */
    public readonly everyone: Role;
    public readonly owners: ReadonlySet<string>;
    private readonly byId: Map<string, Role>;
    /** Each member's roles, from the highest to the lowest. */
    private readonly memberRoles: Map<string, Role[]>;
    /** When each timed-out member's timeout ends, including ones already over. */
    private readonly timeouts: ReadonlyMap<string, number>;

    private constructor(
        roles: Role[],
        everyone: Role,
        grants: Map<string, Set<string>>,
        owners: ReadonlySet<string>,
        timeouts: ReadonlyMap<string, number> = new Map(),
    ) {
        this.roles = [...roles].sort(compareRoles);
        this.everyone = everyone;
        this.owners = owners;
        this.timeouts = timeouts;
        this.byId = new Map(this.roles.map((role) => [role.id, role]));
        this.memberRoles = new Map();
        for (const [userId, ids] of grants) {
            const held = this.roles.filter((role) => ids.has(role.id));
            if (held.length > 0) this.memberRoles.set(userId, held);
        }
    }

    /** A server with no roles set up yet: only the everyone role with its default permissions. */
    public static empty(owners: ReadonlySet<string> = new Set()): ServerRoles {
        return ServerRoles.from({ roles: [], grants: [], owners });
    }

    /** Read a server's roles, honouring only the changes their senders were allowed to make. */
    public static from({
        roles: roleEvents,
        grants: grantEvents,
        timeouts = [],
        owners,
    }: ServerRolesInput): ServerRoles {
        // Sorted, so every app reads the same state the same way whatever order it arrived in.
        const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        const grantKey = (g: RoleGrantInput): string => `${g.roleId}:${g.userId}`;
        const sortedGrants = [...grantEvents].sort((a, b) => byId({ id: grantKey(a) }, { id: grantKey(b) }));
        const written = new Map<string, Role>();
        for (const event of [...roleEvents].sort(byId)) {
            const role = readRole(event.id, event.content, event.sender);
            if (role) written.set(role.id, role);
        }
        const everyoneWritten = written.get(EVERYONE_ROLE_ID);
        written.delete(EVERYONE_ROLE_ID);
        const everyoneEvent: Role = everyoneWritten ?? {
            ...readRole(EVERYONE_ROLE_ID, { permissions: DEFAULT_EVERYONE_PERMISSIONS })!,
            sender: undefined,
        };
        const definitions = [...written.values(), everyoneEvent];
        const grants = sortedGrants.filter((grant) => written.has(grant.roleId));

        // What each role grants once trusted, and which grants are trusted. Owners' changes are trusted at once; the
        // rest are accepted as their senders gain the power to make them, until nothing more changes. Each round can
        // only add trust, so this ends within as many rounds as there are changes.
        const trustedPermissions = new Map<string, Set<Permission>>();
        // Where each role ranks. A role someone other than an owner placed starts at the bottom, and takes its place
        // once its sender is shown to rank above that place: otherwise anyone with Manage Roles could lift their own
        // role above the administrators' and then give themselves Administrator.
        const trustedPositions = new Map<string, number>();
        const trustedGrants = new Map<string, Set<string>>();
        const grantAccepted = new Array<boolean>(grants.length).fill(false);
        const fromOwner = (sender?: string): boolean => !!sender && owners.has(sender);
        // An everyone role nobody wrote has the default permissions; one written by someone else starts with none.
        for (const role of definitions) {
            const trusted = fromOwner(role.sender) || (role === everyoneEvent && !everyoneWritten);
            trustedPermissions.set(role.id, trusted ? new Set(role.permissions) : new Set());
            trustedPositions.set(role.id, fromOwner(role.sender) ? role.position : 0);
        }
        grants.forEach((grant, index) => {
            if (!fromOwner(grant.sender)) return;
            grantAccepted[index] = true;
            addGrant(trustedGrants, grant);
        });

        const trustedRole = (role: Role): Role => {
            const permissions = trustedPermissions.get(role.id)!;
            const unconfirmed = new Set([...role.permissions].filter((p) => !permissions.has(p)));
            return {
                ...role,
                position: trustedPositions.get(role.id)!,
                permissions: new Set(permissions),
                ...(unconfirmed.size ? { unconfirmed } : {}),
            };
        };
        const snapshot = (): ServerRoles =>
            new ServerRoles([...written.values()].map(trustedRole), trustedRole(everyoneEvent), trustedGrants, owners);

        for (let round = 0; round <= definitions.length + grants.length; round++) {
            const current = snapshot();
            let changed = false;
            for (const role of definitions) {
                if (!role.sender || fromOwner(role.sender)) continue;
                if (role !== everyoneEvent && trustedPositions.get(role.id) !== role.position) {
                    const placed = current.role(role.id);
                    const top = current.highestRole(role.sender);
                    if (
                        placed &&
                        top &&
                        current.canManageRole(role.sender, placed) &&
                        compareRoles(top, { ...placed, position: role.position }) < 0
                    ) {
                        trustedPositions.set(role.id, role.position);
                        changed = true;
                    }
                }
                const allowed = current.permissionsEditableBy(role.sender, current.role(role.id) ?? role);
                const trusted = trustedPermissions.get(role.id)!;
                for (const permission of role.permissions) {
                    if (allowed.has(permission) && !trusted.has(permission)) {
                        trusted.add(permission);
                        changed = true;
                    }
                }
            }
            grants.forEach((grant, index) => {
                if (grantAccepted[index] || !grant.sender) return;
                const role = current.role(grant.roleId);
                if (!role || !current.canManageRole(grant.sender, role)) return;
                grantAccepted[index] = true;
                addGrant(trustedGrants, grant);
                changed = true;
            });
            if (!changed) break;
        }
        // A timeout counts when whoever set it may time that member out under the roles just worked out.
        const roles = snapshot();
        const trustedTimeouts = new Map<string, number>();
        for (const timeout of [...timeouts].sort((a, b) => byId({ id: a.userId }, { id: b.userId }))) {
            if (timeout.sender && roles.canTimeout(timeout.sender, timeout.userId)) {
                trustedTimeouts.set(timeout.userId, timeout.until);
            }
        }
        return trustedTimeouts.size ? roles.withTimeouts(trustedTimeouts) : roles;
    }

    /** A role by ID, including the everyone role. */
    public role(id: string): Role | undefined {
        return id === EVERYONE_ROLE_ID ? this.everyone : this.byId.get(id);
    }

    /** Whether the server's roles have been set up, so its rooms' levels follow them. */
    public get isSetUp(): boolean {
        return this.hasRoles || this.everyone.sender !== undefined;
    }

    /** Whether the server has any roles besides the everyone role. */
    public get hasRoles(): boolean {
        return this.roles.length > 0;
    }

    /** Whether someone is one of the server's owners. */
    public isOwner(userId: string): boolean {
        return this.owners.has(userId);
    }

    /** A member's roles, from the highest to the lowest, without the everyone role. */
    public rolesOf(userId: string): readonly Role[] {
        return this.memberRoles.get(userId) ?? [];
    }

    /** The people holding a role. Everyone holds the everyone role, so it lists nobody. */
    public membersOf(roleId: string): string[] {
        const members: string[] = [];
        for (const [userId, roles] of this.memberRoles) {
            if (roles.some((role) => role.id === roleId)) members.push(userId);
        }
        return members.sort();
    }

    /** Everyone holding at least one role. */
    public get membersWithRoles(): string[] {
        return [...this.memberRoles.keys()];
    }

    /** A member's highest role, or undefined when they hold none. */
    public highestRole(userId: string): Role | undefined {
        return this.rolesOf(userId)[0];
    }

    /** The role whose colour a member's name takes: their highest role with a colour. */
    public colourRole(userId: string): Role | undefined {
        return this.rolesOf(userId).find((role) => role.colours);
    }

    /** The role whose icon is shown beside a member's name: their highest role with an icon. */
    public iconRole(userId: string): Role | undefined {
        return this.rolesOf(userId).find((role) => role.icon);
    }

    /** The role a member is listed under in the member list: their highest role shown apart. */
    public hoistRole(userId: string): Role | undefined {
        return this.rolesOf(userId).find((role) => role.hoist);
    }

    /** The colour a member's name dot takes: their colour role's first colour, or the default grey. */
    public dotColour(userId: string): string {
        return this.colourRole(userId)?.colours?.primary ?? DEFAULT_ROLE_COLOUR;
    }

    /**
     * What a member may do across the server, as Discord computes it: everything for owners and administrators,
     * otherwise what the everyone role and their roles grant together. `asRoles` computes it as if they held exactly
     * those roles and were no owner, for "View server as role".
     */
    public serverPermissions(userId: string, asRoles?: readonly string[]): Set<Permission> {
        if (!asRoles && this.isOwner(userId)) return new Set(ALL_PERMISSIONS);
        const roles = this.heldRoles(userId, asRoles);
        const permissions = new Set(this.everyone.permissions);
        for (const role of roles) for (const permission of role.permissions) permissions.add(permission);
        if (permissions.has("administrator")) return new Set(ALL_PERMISSIONS);
        return permissions;
    }

    /**
     * What a member may do in one channel, as Discord computes it: the server permissions, then the channel's override
     * for everyone, then its overrides for all the member's roles together (an allow from one role beats a deny from
     * another), then the override for the member alone. Owners and administrators skip the overrides. Someone who may
     * not view the channel may do nothing there.
     */
    public channelPermissions(
        userId: string,
        overwrites: readonly PermissionOverwrite[],
        asRoles?: readonly string[],
    ): Set<Permission> {
        const permissions = this.serverPermissions(userId, asRoles);
        if (permissions.has("administrator")) return permissions;
        // Viewing a channel is only ever taken away channel by channel, so a role can't hide the whole server.
        permissions.add("view_channel");
        const apply = (allow: Iterable<Permission>, deny: Iterable<Permission>): void => {
            for (const permission of deny) permissions.delete(permission);
            for (const permission of allow) permissions.add(permission);
        };
        const everyone = overwrites.find((o) => o.type === "role" && o.id === EVERYONE_ROLE_ID);
        if (everyone) apply(everyone.allow, everyone.deny);
        const held = new Set(this.heldRoles(userId, asRoles).map((role) => role.id));
        const allow = new Set<Permission>();
        const deny = new Set<Permission>();
        for (const overwrite of overwrites) {
            if (overwrite.type !== "role" || !held.has(overwrite.id)) continue;
            overwrite.allow.forEach((p) => allow.add(p));
            overwrite.deny.forEach((p) => deny.add(p));
        }
        apply(allow, deny);
        const own = asRoles ? undefined : overwrites.find((o) => o.type === "member" && o.id === userId);
        if (own) apply(own.allow, own.deny);
        // Administrator only counts from the server's roles: a channel cannot make someone an administrator.
        permissions.delete("administrator");
        if (!permissions.has("view_channel")) return new Set();
        return permissions;
    }

    /** Whether a member may see a channel and be in it. */
    public canViewChannel(userId: string, overwrites: readonly PermissionOverwrite[]): boolean {
        return this.channelPermissions(userId, overwrites).has("view_channel");
    }

    /** Whether a channel is private: its overrides take Viewing the channel away from everyone. */
    public isPrivateChannel(overwrites: readonly PermissionOverwrite[]): boolean {
        return !this.canViewChannel(ANY_MEMBER, overwrites);
    }

    /**
     * A channel's overrides as far as whoever last wrote them could grant them. Anyone allowed to change a channel's
     * overrides may write any, so, as in Discord, an override only allows what its writer may do across the server;
     * owners may allow anything. Taking permissions away is never more than they could do already.
     */
    public trustedOverwrites(overwrites: readonly PermissionOverwrite[], sender?: string): PermissionOverwrite[] {
        if (sender && this.isOwner(sender)) return [...overwrites];
        // Anyone who may change the overrides may let people view the channel.
        const grantable = sender ? new Set([...this.serverPermissions(sender), "view_channel"]) : new Set<Permission>();
        return overwrites.map((overwrite) => ({
            ...overwrite,
            allow: overwrite.allow.filter((permission) => grantable.has(permission)),
        }));
    }

    /**
     * Whether `actorId` ranks above `targetId`: owners above everyone but other owners, otherwise a strictly higher
     * highest role. Someone without roles ranks above nobody, as in Discord.
     */
    public outranks(actorId: string, targetId: string): boolean {
        if (actorId === targetId) return false;
        if (this.isOwner(targetId)) return false;
        if (this.isOwner(actorId)) return true;
        const mine = this.highestRole(actorId);
        if (!mine) return false;
        const theirs = this.highestRole(targetId);
        return !theirs || compareRoles(mine, theirs) < 0;
    }

    /**
     * When a member's timeout ends, or undefined when they aren't timed out at `now`. While it lasts they may do nothing
     * but read, as in Discord.
     */
    public timedOutUntil(userId: string, now: number): number | undefined {
        const until = this.timeouts.get(userId);
        return until !== undefined && until > now ? until : undefined;
    }

    /** The members timed out at `now`. */
    public timedOutMembers(now: number): string[] {
        return [...this.timeouts].filter(([, until]) => until > now).map(([userId]) => userId);
    }

    /** When the next timeout after `now` ends, so it can be lifted then. */
    public nextTimeoutEnd(now: number): number | undefined {
        const ends = [...this.timeouts.values()].filter((until) => until > now);
        return ends.length ? Math.min(...ends) : undefined;
    }

    /**
     * Whether `actorId` may time out `targetId`, or lift their timeout: they need Timeout Members and to rank above
     * them, as in Discord. Owners and administrators can't be timed out.
     */
    public canTimeout(actorId: string, targetId: string): boolean {
        if (!this.outranks(actorId, targetId)) return false;
        if (this.serverPermissions(targetId).has("administrator")) return false;
        return this.serverPermissions(actorId).has("timeout_members");
    }

    /**
     * Whether `actorId` may give, take, edit or delete a role: owners any role; others need Manage Roles and a highest
     * role above it. The everyone role can never be given or taken.
     */
    public canManageRole(actorId: string, role: Role): boolean {
        if (role.id === EVERYONE_ROLE_ID) return false;
        if (this.isOwner(actorId)) return true;
        if (!this.serverPermissions(actorId).has("manage_roles")) return false;
        const mine = this.highestRole(actorId);
        return !!mine && compareRoles(mine, role) < 0;
    }

    /**
     * Whether `actorId` may view the server as someone holding a role, as Discord decides for "View Server As Role":
     * owners as any role; others need Manage Server and Manage Roles, and only as a role below their highest, or as
     * their highest.
     */
    public canViewServerAs(actorId: string, role: Role): boolean {
        if (this.isOwner(actorId)) return true;
        const permissions = this.serverPermissions(actorId);
        if (!permissions.has("manage_server") || !permissions.has("manage_roles")) return false;
        if (role.id === EVERYONE_ROLE_ID) return true;
        const mine = this.highestRole(actorId);
        return !!mine && (mine.id === role.id || compareRoles(mine, role) < 0);
    }

    /** Whether `actorId` may change what a role allows: as {@link canManageRole}, and anyone with Manage Roles for everyone. */
    public canEditRole(actorId: string, role: Role): boolean {
        if (role.id === EVERYONE_ROLE_ID) {
            return this.isOwner(actorId) || this.serverPermissions(actorId).has("manage_roles");
        }
        return this.canManageRole(actorId, role);
    }

    /**
     * The permissions `actorId` may switch on or off for a role: none unless they may edit it, otherwise only
     * permissions they have themselves, as in Discord. Owners may switch any.
     */
    public permissionsEditableBy(actorId: string, role: Role): Set<Permission> {
        if (!this.canEditRole(actorId, role)) return new Set();
        return this.serverPermissions(actorId);
    }

    /**
     * Why `actorId` may not switch a permission of a role, or undefined when they may. Besides needing the
     * permission themselves, nobody may take a permission away from a role when that would take it from themselves.
     */
    public permissionLock(
        actorId: string,
        role: Role,
        permission: Permission,
    ): "no_access" | "not_held" | "self_lockout" | undefined {
        if (!this.canEditRole(actorId, role)) return "no_access";
        if (this.isOwner(actorId)) return undefined;
        const mine = this.serverPermissions(actorId);
        if (!mine.has(permission)) return "not_held";
        if (role.permissions.has(permission)) {
            const without = this.withRole({
                ...role,
                permissions: new Set([...role.permissions].filter((p) => p !== permission)),
            });
            if (!without.serverPermissions(actorId).has(permission)) return "self_lockout";
        }
        return undefined;
    }

    /** These roles with one role replaced (or added), keeping who holds what. For previews and checks. */
    public withRole(role: Role): ServerRoles {
        const grants = new Map<string, Set<string>>();
        for (const [userId, roles] of this.memberRoles) grants.set(userId, new Set(roles.map((r) => r.id)));
        if (role.id === EVERYONE_ROLE_ID) {
            return new ServerRoles([...this.roles], role, grants, this.owners, this.timeouts);
        }
        const roles = this.roles.filter((r) => r.id !== role.id);
        roles.push(role);
        return new ServerRoles(roles, this.everyone, grants, this.owners, this.timeouts);
    }

    /** These roles without one role, as after deleting it. For previews and checks. */
    public withoutRole(roleId: string): ServerRoles {
        const grants = new Map<string, Set<string>>();
        for (const [userId, roles] of this.memberRoles) grants.set(userId, new Set(roles.map((r) => r.id)));
        return new ServerRoles(
            this.roles.filter((r) => r.id !== roleId),
            this.everyone,
            grants,
            this.owners,
            this.timeouts,
        );
    }

    /** These roles with one member's roles replaced. For previews and checks. */
    public withMemberRoles(userId: string, roleIds: readonly string[]): ServerRoles {
        const grants = new Map<string, Set<string>>();
        for (const [member, roles] of this.memberRoles) grants.set(member, new Set(roles.map((r) => r.id)));
        grants.set(userId, new Set(roleIds));
        return new ServerRoles([...this.roles], this.everyone, grants, this.owners, this.timeouts);
    }

    /** These roles with one member's timeout set to end at `until`, or lifted. For previews and checks. */
    public withTimeout(userId: string, until: number | undefined): ServerRoles {
        const timeouts = new Map(this.timeouts);
        if (until === undefined) timeouts.delete(userId);
        else timeouts.set(userId, until);
        return this.withTimeouts(timeouts);
    }

    /** These roles with members' timeouts replaced. For previews and checks. */
    public withTimeouts(timeouts: ReadonlyMap<string, number>): ServerRoles {
        const grants = new Map<string, Set<string>>();
        for (const [member, roles] of this.memberRoles) grants.set(member, new Set(roles.map((r) => r.id)));
        return new ServerRoles([...this.roles], this.everyone, grants, this.owners, timeouts);
    }

    private heldRoles(userId: string, asRoles?: readonly string[]): readonly Role[] {
        if (!asRoles) return this.rolesOf(userId);
        return this.roles.filter((role) => asRoles.includes(role.id));
    }
}

function addGrant(grants: Map<string, Set<string>>, grant: RoleGrantInput): void {
    const held = grants.get(grant.userId) ?? new Set<string>();
    held.add(grant.roleId);
    grants.set(grant.userId, held);
}
