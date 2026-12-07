import React, { type JSX, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { type Room, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { RoleIcon } from "@element-hq/web-shared-components";

import { useTypedEventEmitter } from "../../../hooks/useEventEmitter";
import { RoleStore, RoleStoreEvent } from "../../../roles/RoleStore";
import { roleIconValue } from "../../../roles/useRoleAppearance";
import { type Role } from "../../../roles/ServerRoles";
import { serverOfRoom } from "../../../utils/serverNickname";
import { sdkRoomMemberToRoomMember } from "../../viewmodels/memberlist/MemberListViewModel";
import UIStore from "../../../stores/UIStore";
import { RoomMemberTileView } from "../rooms/MemberList/tiles/RoomMemberTileView";
import { _t } from "../../../languageHandler";

interface Props {
    /** The room the mention is in. */
    room: Room;
    role: Role;
    /** The mention the popout opens beside. */
    anchor: HTMLElement;
    onClose: () => void;
}

/**
 * Discord's role popout, opened from a role mention: the role's icon, name and member count over its members, each as
 * a member list row. Clicking one opens their profile.
 */
export function RoleMentionPopout({ room, role, anchor, onClose }: Props): JSX.Element {
    const panel = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState<{ left: number; top: number }>();
    const [version, bump] = useReducer((value: number) => value + 1, 0);
    const space = serverOfRoom(room.client, room);
    useTypedEventEmitter(RoleStore.instance, RoleStoreEvent.Changed, bump);
    useTypedEventEmitter(room.client, RoomStateEvent.Members, bump);

    const members = useMemo(() => {
        // Read again whenever roles or memberships change.
        void version;
        if (!space) return [];
        return RoleStore.instance
            .rolesOf(space)
            .membersOf(role.id)
            .map((userId) => space.getMember(userId))
            .filter((member) => member?.membership === KnownMembership.Join)
            .map((sdkMember) => {
                const item = sdkRoomMemberToRoomMember(sdkMember!);
                return { item, member: item.member! };
            })
            .sort((a, b) => a.member.name.localeCompare(b.member.name));
    }, [space, role.id, version]);

    // To the right of the mention, as Discord places it, kept inside the window.
    useLayoutEffect(() => {
        const place = (): void => {
            const rect = anchor.getBoundingClientRect();
            const box = panel.current?.getBoundingClientRect();
            if (!box) return;
            const gutter = 10;
            const fitsRight = rect.right + gutter + box.width <= UIStore.instance.windowWidth - gutter;
            const left = fitsRight ? rect.right + gutter : rect.left - gutter - box.width;
            setPosition({
                left: Math.max(gutter, left),
                top: Math.max(gutter, Math.min(rect.top, UIStore.instance.windowHeight - box.height - gutter)),
            });
        };
        place();
        window.addEventListener("resize", place);
        return () => window.removeEventListener("resize", place);
    }, [anchor, members.length]);

    // Escape and a click outside close it. A profile card opened from a row closes it too, as Discord's does.
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            onClose();
            anchor.focus();
        };
        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target as Node;
            if (panel.current?.contains(target) || anchor.contains(target)) return;
            onClose();
        };
        document.addEventListener("keydown", onKeyDown, true);
        document.addEventListener("pointerdown", onPointerDown, true);
        return () => {
            document.removeEventListener("keydown", onKeyDown, true);
            document.removeEventListener("pointerdown", onPointerDown, true);
        };
    }, [anchor, onClose]);

    const icon = role.icon ? roleIconValue(room.client, role.icon) : undefined;
    const heading = _t("timeline|role_mention|members", { name: role.name, count: members.length });
    return createPortal(
        <div
            ref={panel}
            className="mx_RoleMentionPopout"
            role="dialog"
            aria-label={heading}
            style={position ?? { visibility: "hidden" }}
        >
            <h2 className="mx_RoleMentionPopout_heading">
                {icon && <RoleIcon icon={icon} roleName={role.name} size={16} />}
                <span>{heading}</span>
            </h2>
            <div className="mx_MemberListView mx_RoleMentionPopout_members" role="list">
                {members.map(({ item, member }, index) => (
                    <RoomMemberTileView
                        key={member.userId}
                        item={item}
                        member={member}
                        index={index}
                        memberCount={members.length}
                        showPresence
                        showRole={false}
                        tabIndex={0}
                        onFocus={() => {}}
                    />
                ))}
            </div>
        </div>,
        // Inside the app's frame, whose styles the member rows take.
        anchor.closest(".mx_MatrixChat_wrapper") ?? document.body,
    );
}
