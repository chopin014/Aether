/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { ChannelPermissionsView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../../../../../contexts/MatrixClientContext";
import { ChannelPermissionsViewModel } from "../../../../../viewmodels/roles/ChannelPermissionsViewModel";

interface Props {
    /** The channel. */
    room: Room;
    /** The server whose roles apply in it. */
    space: Room;
}

/** The Permissions tab of a channel in a server that uses roles: private access and per-channel overrides. */
export function ChannelPermissionsTab({ room, space }: Props): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(() => new ChannelPermissionsViewModel({ client, space, room }));
    return <ChannelPermissionsView vm={vm} />;
}
