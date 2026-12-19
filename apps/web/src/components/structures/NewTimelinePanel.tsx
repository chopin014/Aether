/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useEffect, type ComponentProps, type JSX } from "react";
import { useCreateAutoDisposedViewModel } from "@element-hq/web-shared-components";

import {
    RoomTimelineViewModel,
    type RoomTimelineViewSnapshot,
} from "../../viewmodels/room/timeline/RoomTimelineViewModel";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { NewTimelineRenderer } from "./NewTimelineRenderer";
import { useFirstScreenPart } from "../../performance/useFirstScreenPart";

/** Whether the timeline shows messages, rather than only loading or nothing. */
function hasMessages({ items }: RoomTimelineViewSnapshot): boolean {
    return items.some((item) => item.kind === "event" || item.kind === "event-group");
}

/** A room timeline that owns its view model; see {@link NewTimelinePanel}. */
interface NewTimelinePanelProps extends Omit<ComponentProps<typeof NewTimelineRenderer>, "vm"> {
    /**
     * Whether what the timeline shows once it has loaded is read straight away, without waiting for the reader to be
     * active. The room view sets it when the reader opened the room themselves, as for the old timeline.
     */
    sendReadReceiptOnLoad?: boolean;
    /**
     * Whether read receipts and the fully read marker move on by themselves while the reader is active. When off, as
     * in a room view a module embeds, they move only when the room view asks, on focus. Read once, when the panel is
     * created, as by the old timeline. Default true.
     */
    enableReadReceiptsAndMarkersOnActivity?: boolean;
}

/**
 * The MVVM room timeline: the shared TimelineView from shared-components with a RoomTimelineViewModel. Used
 * unless `feature_new_timeline` is turned off.
 *
 * It makes the view model for as long as it is mounted, starts it and disposes of it, and draws it with
 * {@link NewTimelineRenderer}.
 */
export function NewTimelinePanel({
    sendReadReceiptOnLoad = false,
    enableReadReceiptsAndMarkersOnActivity = true,
    ...rendererProps
}: Readonly<NewTimelinePanelProps>): JSX.Element {
    const client = useMatrixClientContext();
    const { room, highlightedEventId, showReadReceipts = true } = rendererProps;

    // Creating the view model does nothing on its own — it starts listening only
    // when start() is called in the effect below. React can build one of these and
    // throw it away, and anything it had already started would have leaked.
    const vm = useCreateAutoDisposedViewModel(
        () =>
            new RoomTimelineViewModel({
                client,
                room,
                initialEventId: highlightedEventId,
                showReadReceipts,
                sendReadReceiptOnLoad,
                enableReadReceiptsAndMarkersOnActivity,
            }),
    );

    useEffect(() => {
        vm.setSendReadReceiptOnLoad(!!sendReadReceiptOnLoad);
    }, [vm, sendReadReceiptOnLoad]);

    useEffect(() => {
        vm.start();
        // Disposal is handled by useCreateAutoDisposedViewModel; no cleanup needed here.
    }, [vm]);

    useFirstScreenPart("room", vm, hasMessages, "room_shown");

    return <NewTimelineRenderer vm={vm} {...rendererProps} />;
}
