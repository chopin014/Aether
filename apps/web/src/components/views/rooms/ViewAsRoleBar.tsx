import React, { type JSX, useEffect, useReducer } from "react";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { useCreateAutoDisposedViewModel, ViewAsRoleBarView } from "@element-hq/web-shared-components";

import { useTypedEventEmitter } from "../../../hooks/useEventEmitter";
import { ViewAsRoleStore, ViewAsRoleStoreEvent } from "../../../roles/ViewAsRoleStore";
import { ViewAsRoleBarViewModel } from "../../../viewmodels/roles/ViewAsRoleBarViewModel";
import { VIEWING_AS_ROLE_CLASS } from "../../../vector/platform/watchWindowControlsTheme";

/**
 * The notice across the top of the app while the user views a server as some roles, or nothing when they don't.
 */
export function ViewAsRoleBar({ client }: { client: MatrixClient }): JSX.Element | null {
    const [, bump] = useReducer((value: number) => value + 1, 0);
    useTypedEventEmitter(ViewAsRoleStore.instance, ViewAsRoleStoreEvent.Changed, bump);
    const viewing = ViewAsRoleStore.instance.current;
    const space = viewing ? client.getRoom(viewing.spaceId) : null;
    if (!space) return null;
    return <ServerNotice key={space.roomId} client={client} space={space} />;
}

function ServerNotice({ client, space }: { client: MatrixClient; space: Room }): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new ViewAsRoleBarViewModel({ client, space }));
    useEffect(() => {
        document.body.classList.add(VIEWING_AS_ROLE_CLASS);
        return () => document.body.classList.remove(VIEWING_AS_ROLE_CLASS);
    }, []);
    return (
        <div className="mx_ViewAsRoleNotice">
            <ViewAsRoleBarView vm={vm} />
        </div>
    );
}
