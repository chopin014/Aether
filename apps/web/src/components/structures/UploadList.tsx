import React, { type JSX } from "react";
import { UploadListView, useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";
import { type IEventRelation, type Room } from "matrix-js-sdk/src/matrix";

import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { UploadListViewModel } from "../../viewmodels/room/UploadListViewModel";

interface UploadListProps {
    room: Room;
    /** The thread whose files it shows, or nothing for the room's own. */
    relation?: IEventRelation;
}

function UploadsOf({ room, relation }: UploadListProps): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(() => new UploadListViewModel({ client, roomId: room.roomId, relation }));
    return <UploadListView vm={vm} className="mx_UploadList" />;
}

/** The files being sent, at the end of a room or thread's timeline. */
export function UploadList({ room, relation }: UploadListProps): JSX.Element {
    // Each room and thread has a list of its own.
    return <UploadsOf key={`${room.roomId} ${relation?.event_id ?? ""}`} room={room} relation={relation} />;
}
