import React, { type JSX, useReducer } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { useCreateAutoDisposedViewModel, ViewAsRoleBarView } from "@element-hq/web-shared-components";

import { useTypedEventEmitter } from "../../../hooks/useEventEmitter";
import { ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../../roles/ViewAsRoleStore";
import { ViewAsRoleBarViewModel } from "../../../viewmodels/roles/ViewAsRoleBarViewModel";
import { serverOfRoom } from "../../../utils/serverNickname";

/**
 * The bar across a channel while the user views its server as some roles, or nothing when they don't.
 */
export function ViewAsRoleBar({ room }: { room: Room }): JSX.Element | null {
    const [, bump] = useReducer((value: number) => value + 1, 0);
    useTypedEventEmitter(ViewAsRoleStore.instance, ViewAsRoleStoreEvent.Changed, bump);
    const space = serverOfRoom(room.client, room);
    if (!space || !ViewAsRoleStore.instance.rolesFor(space.roomId)) return null;
    return <ServerBar key={space.roomId} space={space} />;
}

function ServerBar({ space }: { space: Room }): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new ViewAsRoleBarViewModel({ space }));
    return <ViewAsRoleBarView vm={vm} />;
}
