import React, { type JSX } from "react";
import classNames from "classnames";

import BaseAvatar from "../avatars/BaseAvatar";
import InlineSpinner from "../elements/InlineSpinner";
import { SpaceButton } from "./SpaceTreeLevel";
import defaultDispatcher from "../../../dispatcher/dispatcher";
import { Action } from "../../../dispatcher/actions";
import { type ViewRoomPayload } from "../../../dispatcher/payloads/ViewRoomPayload";
import { mediaFromMxc } from "../../../customisations/Media";
import { type PendingServer } from "../../../stores/spaces/PendingServersStore";

/** Props for {@link PendingServerItem}. */
interface PendingServerItemProps {
    /** The server being joined. */
    server: PendingServer;
    /** Whether the user is looking at it. */
    selected: boolean;
    /** Whether the panel shows icons only. */
    isPanelCollapsed: boolean;
}

/**
 * A server in the rail that the user is joining, shown from the moment the join starts until the server itself
 * arrives and takes its place. Pressing it goes back to the join under way.
 */
export function PendingServerItem({ server, selected, isPanelCollapsed }: PendingServerItemProps): JSX.Element {
    const onClick = (): void => {
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: server.roomId,
            joining: true,
            metricsTrigger: undefined,
        });
    };

    return (
        <li
            className={classNames("mx_SpaceItem mx_SpaceItem_pending", { collapsed: isPanelCollapsed })}
            role="treeitem"
            aria-selected={selected}
            aria-busy={true}
        >
            <SpaceButton
                className="mx_SpaceButton_pending"
                label={server.name}
                selected={selected}
                isNarrow={isPanelCollapsed}
                size="32px"
                onClick={onClick}
                placeholderAvatar={
                    <div className="mx_SpaceButton_pendingAvatar">
                        <BaseAvatar
                            name={server.name}
                            idName={server.roomId}
                            url={server.avatarUrl ? mediaFromMxc(server.avatarUrl).getSquareThumbnailHttp(48) : null}
                            size="32px"
                            type="square"
                        />
                        <div className="mx_SpaceButton_pendingSpinner">
                            <InlineSpinner size={14} />
                        </div>
                    </div>
                }
            />
        </li>
    );
}
