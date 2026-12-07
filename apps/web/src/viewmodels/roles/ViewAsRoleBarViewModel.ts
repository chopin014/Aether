import {
    BaseViewModel,
    type ViewAsRoleBarViewModel as ViewAsRoleBarViewModelInterface,
    type ViewAsRoleBarViewSnapshot,
} from "@element-hq/web-shared-components";
import { type Room, RoomEvent } from "matrix-js-sdk/src/matrix";

import { RoleStore, RoleStoreEvent } from "../../roles/RoleStore";
import { ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../roles/ViewAsRoleStore";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type OpenSpaceSettingsPayload } from "../../dispatcher/payloads/OpenSpaceSettingsPayload";
import { SpaceSettingsTab } from "../../components/views/dialogs/SpaceSettingsDialog";

/** The server the bar is shown in. */
export interface ViewAsRoleBarViewModelProps {
    space: Room;
}

/** The bar shown while the user views a server as some roles (see {@link ViewAsRoleStore}). */
export class ViewAsRoleBarViewModel
    extends BaseViewModel<ViewAsRoleBarViewSnapshot, ViewAsRoleBarViewModelProps>
    implements ViewAsRoleBarViewModelInterface
{
    public constructor(props: ViewAsRoleBarViewModelProps) {
        super(props, ViewAsRoleBarViewModel.snapshotOf(props.space));
        this.disposables.trackListener(ViewAsRoleStore.instance, ViewAsRoleStoreEvent.Changed, this.refresh);
        this.disposables.trackListener(RoleStore.instance, RoleStoreEvent.Changed, this.refresh);
        this.disposables.trackListener(props.space, RoomEvent.Name, this.refresh);
    }

    private static snapshotOf(space: Room): ViewAsRoleBarViewSnapshot {
        const viewedAs = ViewAsRoleStore.instance.rolesFor(space.roomId) ?? [];
        return {
            serverName: space.name,
            roles: RoleStore.instance.rolesOf(space).roles.map((role) => ({
                id: role.id,
                name: role.name,
                colours: role.colours,
                selected: viewedAs.includes(role.id),
            })),
        };
    }

    private readonly refresh = (): void => {
        this.snapshot.set(ViewAsRoleBarViewModel.snapshotOf(this.props.space));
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

    public exit = (): void => {
        ViewAsRoleStore.instance.stop();
    };
}
