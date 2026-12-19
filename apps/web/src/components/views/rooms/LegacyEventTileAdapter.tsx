/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { memo, type JSX } from "react";
import type { EventSendState } from "@element-hq/web-shared-components";

import { EventStatus, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import EventTile, { type GetRelationsForEvent, type IReadReceiptProps } from "./EventTile";
import type { Layout } from "../../../settings/enums/Layout";
import type { IReadReceiptPosition } from "./ReadReceiptMarker";
import type { RoomPermalinkCreator } from "../../../utils/permalinks/Permalinks";
import type LegacyCallEventGrouper from "../../structures/LegacyCallEventGrouper";
import type EditorStateTransfer from "../../../utils/EditorStateTransfer";

/**
 * Row-level props that the RoomTimelineViewModel attaches to each
 * legacy event item. These mirror what MessagePanel passes to EventTile today.
 */
export interface LegacyEventTileAdapterProps {
    mxEvent: MatrixEvent;
    /**
     * The tile's element. A `div` by default, as the shared TimelineView puts each row in its own list item; a list
     * of tiles inside a row, such as a gallery, makes each tile an `li`.
     */
    as?: "div" | "li";

    // Position / continuation
    continuation?: boolean;
    last?: boolean;
    lastInSection?: boolean;
    lastSuccessful?: boolean;
    isSelectedEvent?: boolean;

    // Content control
    isRedacted?: boolean;
    replacingEventId?: string;
    hideSender?: boolean;

    // Read state
    readReceipts?: IReadReceiptProps[];
    readReceiptMap?: { [userId: string]: IReadReceiptPosition };
    showReadReceipts?: boolean;
    /**
     * Whether the whole timeline is being removed, such as when another room opens. Receipt avatars then skip
     * noting where they were drawn, which would make the browser lay the page out again for each of them.
     */
    checkUnmounting?: () => boolean;

    // Display options
    layout?: Layout;
    showReactions?: boolean;
    showUrlPreview?: boolean;
    isTwelveHour?: boolean;
    alwaysShowTimestamps?: boolean;

    // Relations and groupers
    getRelationsForEvent?: GetRelationsForEvent;
    permalinkCreator?: RoomPermalinkCreator;
    callEventGrouper?: LegacyCallEventGrouper;

    /** Set only on the message being edited; that tile shows the edit box. */
    editState?: EditorStateTransfer;

    /** The row's send state, from the view model. */
    sendState?: EventSendState;
}

/** The legacy tile takes the SDK's status; this is the one it would read off the event. */
const EVENT_STATUS: Record<EventSendState, EventStatus> = {
    encrypting: EventStatus.ENCRYPTING,
    sending: EventStatus.SENDING,
    sent: EventStatus.SENT,
    failed: EventStatus.NOT_SENT,
};

/**
 * Renders an unmigrated event using the legacy EventTile.
 *
 * The new shared timeline calls `renderItem(item)` for each row.
 * For items that are not yet migrated to MVVM, the web-side
 * renderItem implementation returns `<LegacyEventTileAdapter {...rowProps} />`.
 *
 * Memoised: the timeline draws every row again whenever what it draws them with changes, such as which message is
 * highlighted or the newest, and only the rows whose own props change need drawing again. Changes inside the event
 * reach the tile through its own listeners, and through the props the view model gives it as it rebuilds its rows.
 */
export const LegacyEventTileAdapter = memo(function LegacyEventTileAdapter(
    props: Readonly<LegacyEventTileAdapterProps>,
): JSX.Element {
    return (
        <EventTile
            // The shared TimelineView wraps each row in its own semantic <li>, so
            // the tile itself renders as a <div> to avoid a nested list item.
            as={props.as ?? "div"}
            mxEvent={props.mxEvent}
            continuation={props.continuation}
            last={props.last}
            lastInSection={props.lastInSection}
            lastSuccessful={props.lastSuccessful}
            isSelectedEvent={props.isSelectedEvent}
            isRedacted={props.isRedacted}
            replacingEventId={props.replacingEventId}
            hideSender={props.hideSender}
            readReceipts={props.readReceipts}
            readReceiptMap={props.readReceiptMap}
            showReadReceipts={props.showReadReceipts}
            checkUnmounting={props.checkUnmounting}
            layout={props.layout}
            showReactions={props.showReactions}
            showUrlPreview={props.showUrlPreview}
            isTwelveHour={props.isTwelveHour}
            alwaysShowTimestamps={props.alwaysShowTimestamps}
            getRelationsForEvent={props.getRelationsForEvent}
            permalinkCreator={props.permalinkCreator}
            callEventGrouper={props.callEventGrouper}
            editState={props.editState}
            eventSendStatus={props.sendState && EVENT_STATUS[props.sendState]}
            compactReplyPreview={true}
        />
    );
});
