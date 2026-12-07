/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useMemo, useReducer } from "react";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { type RoleColoursValue, type RoleIconValue } from "@element-hq/web-shared-components";

import { useMatrixClientContext } from "../contexts/MatrixClientContext";
import { useTypedEventEmitter } from "../hooks/useEventEmitter";
import { mediaFromMxc } from "../customisations/Media";
import { type RoleIcon } from "./roleEvents";
import { RoleStore, RoleStoreEvent } from "./RoleStore";

/** How someone's roles in a server show beside their name. */
export interface RoleAppearance {
    /** The colours of their highest coloured role. */
    colours?: RoleColoursValue;
    /** The icon of their highest role with one. */
    icon?: { icon: RoleIconValue; roleName: string };
}

/** A role icon ready to draw: an emoji, or an image's thumbnail address. */
export function roleIconValue(client: MatrixClient, icon: RoleIcon): RoleIconValue | undefined {
    if ("emoji" in icon) return { emoji: icon.emoji };
    const url = mediaFromMxc(icon.mxc, client).getSquareThumbnailHttp(48);
    return url ? { url } : undefined;
}

/** How someone's roles show in a room: those of the server holding the room, nothing outside servers. */
export function roleAppearance(client: MatrixClient, roomId: string, userId: string): RoleAppearance | undefined {
    const room = client.getRoom(roomId);
    if (!room) return undefined;
    const found = RoleStore.instance.rolesForRoom(client, room);
    if (!found?.roles.hasRoles) return undefined;
    const colourRole = found.roles.colourRole(userId);
    const iconRole = found.roles.iconRole(userId);
    const icon = iconRole?.icon ? roleIconValue(client, iconRole.icon) : undefined;
    if (!colourRole && !icon) return undefined;
    return {
        colours: colourRole?.colours,
        icon: icon && iconRole ? { icon, roleName: iconRole.name } : undefined,
    };
}

/** {@link roleAppearance}, kept up to date as roles change. */
export function useRoleAppearance(roomId: string | undefined, userId: string | undefined): RoleAppearance | undefined {
    // Views drawn outside a signed-in client, such as previews, have no client and show no roles.
    const client = useMatrixClientContext() as MatrixClient | null;
    const [version, bump] = useReducer((value: number) => value + 1, 0);
    useTypedEventEmitter(RoleStore.instance, RoleStoreEvent.Changed, bump);
    return useMemo(() => {
        // Read again whenever any server's roles change.
        void version;
        if (!client || !roomId || !userId) return undefined;
        try {
            return roleAppearance(client, roomId, userId);
        } catch (error) {
            // Role colours only decorate a name; failing to read them must never break the message or row showing it.
            logger.warn("Could not read role colours", error);
            return undefined;
        }
    }, [client, roomId, userId, version]);
}
