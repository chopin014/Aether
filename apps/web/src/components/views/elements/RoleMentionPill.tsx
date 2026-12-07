import React, { type CSSProperties, type JSX, useMemo, useReducer, useRef, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { RoleName } from "@element-hq/web-shared-components";

import { useTypedEventEmitter } from "../../../hooks/useEventEmitter";
import { RoleStore, RoleStoreEvent } from "../../../roles/RoleStore";
import { mentionedRole, roleMentionText } from "../../../roles/roleMentions";
import { RoleMentionPopout } from "./RoleMentionPopout";

interface Props {
    /** The room the message is in, whose server the role belongs to. */
    room: Room;
    /** The role's ID. */
    roleId: string;
    /** The text the message holds for the mention, shown when the role no longer exists. */
    text: string;
}

/**
 * A role mention in a message, as Discord draws it: the role's name as it is now, in its colours on a light wash of
 * them, opening the role's members when clicked. A role that was deleted is plain text, as on Discord, keeping the
 * name it had when the message was sent.
 */
export function RoleMentionPill({ room, roleId, text }: Props): JSX.Element {
    const [version, bump] = useReducer((value: number) => value + 1, 0);
    useTypedEventEmitter(RoleStore.instance, RoleStoreEvent.Changed, bump);
    const role = useMemo(() => {
        // Read again whenever any server's roles change.
        void version;
        return mentionedRole(room.client, room, roleId);
    }, [room, roleId, version]);
    const pill = useRef<HTMLSpanElement>(null);
    const [open, setOpen] = useState(false);

    if (!role) return <span>{text}</span>;

    const colour = role.colours?.primary;
    const style = colour ? ({ "--mx-role-colour": colour } as CSSProperties) : undefined;
    const toggle = (): void => setOpen((value) => !value);
    return (
        <>
            <span
                ref={pill}
                className="mx_Pill mx_Pill_desktopMention mx_RolePill"
                style={style}
                role="button"
                tabIndex={0}
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={toggle}
                onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    toggle();
                }}
            >
                <span className="mx_Pill_text">
                    <RoleName colours={role.colours}>{roleMentionText(role.name)}</RoleName>
                </span>
            </span>
            {open && pill.current && (
                <RoleMentionPopout room={room} role={role} anchor={pill.current} onClose={() => setOpen(false)} />
            )}
        </>
    );
}
