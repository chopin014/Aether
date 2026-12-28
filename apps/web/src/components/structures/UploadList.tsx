import React, { type JSX, useContext, useLayoutEffect, useRef } from "react";
import { UploadListView, useCreateAutoDisposedViewModel, useViewModel } from "@element-hq/web-shared-components";
import { type IEventRelation, type Room } from "matrix-js-sdk/src/matrix";

import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { SDKContext } from "../../contexts/SDKContext";
import { UploadListViewModel } from "../../viewmodels/room/UploadListViewModel";

interface UploadListProps {
    room: Room;
    /** The thread whose files it shows, or nothing for the room's own. */
    relation?: IEventRelation;
}

function UploadsOf({ room, relation }: UploadListProps): JSX.Element {
    const client = useMatrixClientContext();
    const vm = useCreateAutoDisposedViewModel(() => new UploadListViewModel({ client, roomId: room.roomId, relation }));

    // The cards take their room from the timeline, which then has to keep its last message in view.
    const { resizeNotifier } = useContext(SDKContext);
    const count = useViewModel(vm).uploads.length;
    const drawnCount = useRef(0);
    useLayoutEffect(() => {
        if (drawnCount.current === count) return;
        drawnCount.current = count;
        resizeNotifier.notifyTimelineHeightChanged();
    }, [count, resizeNotifier]);

    return <UploadListView vm={vm} className="mx_UploadList" />;
}

/** The files being sent, at the end of a room or thread's timeline. */
export function UploadList({ room, relation }: UploadListProps): JSX.Element {
    // Each room and thread has a list of its own.
    return <UploadsOf key={`${room.roomId} ${relation?.event_id ?? ""}`} room={room} relation={relation} />;
}
