/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { ServerRolesView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import SettingsTab from "../settings/tabs/SettingsTab";
import { ServerRolesViewModel } from "../../../viewmodels/roles/ServerRolesViewModel";

interface Props {
    client: MatrixClient;
    space: Room;
    /** Closes the server's settings. */
    closeSettings?: () => void;
}

/** The Roles page of a server's settings. */
export function ServerRolesTab({ client, space, closeSettings }: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(() => new ServerRolesViewModel({ client, space, closeSettings }));
    return (
        <SettingsTab>
            <ServerRolesView vm={vm} />
        </SettingsTab>
    );
}
