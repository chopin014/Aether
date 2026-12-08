import {
    BaseViewModel,
    type ViewAsRoleBarViewModel as ViewAsRoleBarViewModelInterface,
    type ViewAsRoleBarViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import { RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { EVERYONE_ROLE_ID } from "../../roles/roleEvents";
import { showChannelSeenByViewedRoles, ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../roles/ViewAsRoleStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type OpenSpaceSettingsPayload } from "../../dispatcher/payloads/OpenSpaceSettingsPayload";
import { SpaceSettingsTab } from "../../components/views/dialogs/SpaceSettingsDialog";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { UPDATE_EVENT } from "../../stores/AsyncStore";

/** The server viewed as some roles. */
export interface ViewAsRoleBarViewModelProps {
    client: MatrixClient;
    space: Room;
}

/**
 * The notice shown while the user views a server as some roles (see {@link ViewAsRoleStore}). While it is up it also
 * keeps the user out of channels those roles can't see, as Discord does.
 */
export class ViewAsRoleBarViewModel
    extends BaseViewModel<ViewAsRoleBarViewSnapshot, ViewAsRoleBarViewModelProps>
    implements ViewAsRoleBarViewModelInterface
{
    public constructor(props: ViewAsRoleBarViewModelProps) {
        super(props, ViewAsRoleBarViewModel.snapshotOf(props));
        this.disposables.trackListener(ViewAsRoleStore.instance, ViewAsRoleStoreEvent.Changed, this.onViewingChanged);
        this.disposables.trackListener(RoleStore.instance, RoleStoreEvent.Changed, this.onViewingChanged);
        this.disposables.trackListener(
            SDKContextClass.instance.roomViewStore,
            UPDATE_EVENT,
            this.keepToVisibleChannels,
        );
        this.keepToVisibleChannels();
    }

    private static snapshotOf({ client, space }: ViewAsRoleBarViewModelProps): ViewAsRoleBarViewSnapshot {
        const me = client.getSafeUserId();
        const roles = RoleStore.instance.rolesOf(space);
        const viewedAs = ViewAsRoleStore.instance.rolesFor(space.roomId) ?? [];
        return {
            viewingCount: viewedAs.length,
            // As on Discord: the roles below the user's highest and their highest, plus any already picked.
            roles: roles.roles
                .filter((role) => roles.canViewServerAs(me, role) || viewedAs.includes(role.id))
                .map((role) => ({
                    id: role.id,
                    name: role.name,
                    colours: role.colours,
                    selected: viewedAs.includes(role.id),
                })),
            canChangeRoles: roles.canViewServerAs(me, roles.everyone),
        };
    }

    private readonly onViewingChanged = (): void => {
        // Roles can be deleted while viewed; Discord drops them from the roles viewed as.
        const { roomId } = this.props.space;
        const viewedAs = ViewAsRoleStore.instance.rolesFor(roomId);
        const roles = RoleStore.instance.rolesOf(this.props.space);
        const existing = viewedAs?.filter((id) => id !== EVERYONE_ROLE_ID && roles.role(id));
        if (viewedAs && existing && existing.length !== viewedAs.length) {
            ViewAsRoleStore.instance.start(roomId, existing);
            return;
        }
        this.snapshot.set(ViewAsRoleBarViewModel.snapshotOf(this.props));
        this.keepToVisibleChannels();
    };

    private readonly keepToVisibleChannels = (): void => {
        showChannelSeenByViewedRoles(this.props.client, this.props.space);
    };

    public toggleRole = (roleId: string): void => {
        const { roomId } = this.props.space;
        const viewedAs = ViewAsRoleStore.instance.rolesFor(roomId) ?? [];
        ViewAsRoleStore.instance.start(
            roomId,
            viewedAs.includes(roleId) ? viewedAs.filter((id) => id !== roleId) : [...viewedAs, roleId],
        );
    };

    public backToRoles = (): void => {
        ViewAsRoleStore.instance.stop();
        defaultDispatcher.dispatch<OpenSpaceSettingsPayload>({
            action: Action.OpenSpaceSettings,
            space: this.props.space,
            initialTabId: SpaceSettingsTab.ServerRoles,
        });
    };

    public disable = (): void => {
        ViewAsRoleStore.instance.stop();
    };
}
