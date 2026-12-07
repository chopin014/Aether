import { type MatrixClient, type Room, TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import { channelOverwrites, RoleStore } from "./RoleStore";
import { type Permission } from "./permissions";
import { SDKContextClass } from "../contexts/SDKContextClass";
import { type SpaceKey, UPDATE_SELECTED_SPACE } from "../stores/spaces";
import { serverOfRoom } from "../utils/serverNickname";

export enum ViewAsRoleStoreEvent {
    /** Viewing a server as some roles started, changed roles or ended. */
    Changed = "changed",
}

type EventHandlerMap = { [ViewAsRoleStoreEvent.Changed]: () => void };

/** Viewing a server as some roles: the server, and the roles besides the everyone role. */
export interface ViewAsRole {
    spaceId: string;
    roleIds: readonly string[];
}

/**
 * "View server as role", as on Discord: the user sees a server as someone holding only some roles would, to check
 * what those roles can see and do. Only this app's view changes, for this session; nothing is written to the server.
 * The channel list leaves out channels the roles can't see, and the composer and reactions follow what they may do.
 *
 * It ends when the user leaves the server, exits it, or signs out.
 */
export class ViewAsRoleStore extends TypedEventEmitter<ViewAsRoleStoreEvent, EventHandlerMap> {
    private static internalInstance?: ViewAsRoleStore;

    public static get instance(): ViewAsRoleStore {
        ViewAsRoleStore.internalInstance ??= new ViewAsRoleStore();
        return ViewAsRoleStore.internalInstance;
    }

    private viewing?: ViewAsRole;

    /** What the user is viewing a server as, if anything. */
    public get current(): ViewAsRole | undefined {
        return this.viewing;
    }

    /** The roles the user is viewing a server as, or undefined when they see it as themselves. */
    public rolesFor(spaceId: string): readonly string[] | undefined {
        return this.viewing?.spaceId === spaceId ? this.viewing.roleIds : undefined;
    }

    /** Start viewing a server as some roles, or change which. No roles means as someone with just @everyone. */
    public start(spaceId: string, roleIds: readonly string[]): void {
        if (!this.viewing) SDKContextClass.instance.spaceStore.on(UPDATE_SELECTED_SPACE, this.onSelectedSpace);
        this.viewing = { spaceId, roleIds: [...new Set(roleIds)] };
        this.emit(ViewAsRoleStoreEvent.Changed);
    }

    /** See the server as the user again. */
    public stop(): void {
        if (!this.viewing) return;
        SDKContextClass.instance.spaceStore.off(UPDATE_SELECTED_SPACE, this.onSelectedSpace);
        this.viewing = undefined;
        this.emit(ViewAsRoleStoreEvent.Changed);
    }

    private onSelectedSpace = (space: SpaceKey): void => {
        if (space !== this.viewing?.spaceId) this.stop();
    };
}

/**
 * What the user may do in a room while viewing its server as some roles, or undefined when they aren't: the roles'
 * permissions in that channel, as if the user held just them and were no owner.
 */
export function viewedAsPermissions(client: MatrixClient, room: Room): Set<Permission> | undefined {
    const space = serverOfRoom(client, room);
    const asRoles = space && ViewAsRoleStore.instance.rolesFor(space.roomId);
    if (!space || !asRoles) return undefined;
    const roles = RoleStore.instance.rolesOf(space);
    const overwrites = room === space ? [] : channelOverwrites(room, roles);
    return roles.channelPermissions(client.getSafeUserId(), overwrites, asRoles);
}
