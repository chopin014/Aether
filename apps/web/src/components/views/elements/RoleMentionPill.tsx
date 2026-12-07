/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type CSSProperties, type JSX, useMemo, useReducer } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import { useTypedEventEmitter } from "../../../hooks/useEventEmitter";
import { RoleStore, RoleStoreEvent } from "../../../roles/RoleStore";
import { mentionedRole, roleMentionText } from "../../../roles/roleMentions";

interface Props {
    /** The room the message is in, whose server the role belongs to. */
    room: Room;
    /** The role's ID. */
    roleId: string;
    /** The text the message holds for the mention, shown when the role no longer exists. */
    text: string;
}

/**
 * A role mention in a message: the role's name as it is now, in its colour, as Discord shows it. A role that was
 * deleted keeps the name it had when the message was sent, without a colour.
 */
export function RoleMentionPill({ room, roleId, text }: Props): JSX.Element {
    const [version, bump] = useReducer((value: number) => value + 1, 0);
    useTypedEventEmitter(RoleStore.instance, RoleStoreEvent.Changed, bump);
    const role = useMemo(() => {
        // Read again whenever any server's roles change.
        void version;
        return mentionedRole(room.client, room, roleId);
    }, [room, roleId, version]);

    const colour = role?.colours?.primary;
    const style = colour ? ({ "--mx-role-colour": colour } as CSSProperties) : undefined;
    return (
        <span className="mx_Pill mx_Pill_desktopMention mx_RolePill" style={style}>
            <span className="mx_Pill_text">{role ? roleMentionText(role.name) : text}</span>
        </span>
    );
}
