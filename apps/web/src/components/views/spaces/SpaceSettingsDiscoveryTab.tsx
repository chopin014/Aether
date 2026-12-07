/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { ServerDiscoverySettingsView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import SettingsTab from "../settings/tabs/SettingsTab";
import { ServerDiscoverySettingsViewModel } from "../../../viewmodels/desktop/ServerDiscoverySettingsViewModel";

interface Props {
    matrixClient: MatrixClient;
    /** The public server (Space) whose discovery is shown. */
    space: Room;
    /** Opens the tab where the server's icon and description are edited. */
    onEditProfile: () => void;
}

/** The Discovery tab of a server's settings: whether people can find it, and fixes for what is missing. */
export function SpaceSettingsDiscoveryTab({ matrixClient, space, onEditProfile }: Props): JSX.Element {
    const vm = useCreateAutoDisposedViewModel(
        () => new ServerDiscoverySettingsViewModel({ client: matrixClient, space, onEditProfile }),
    );
    return (
        <SettingsTab>
            <ServerDiscoverySettingsView vm={vm} />
        </SettingsTab>
    );
}
