import { useCallback, useReducer, useRef, useLayoutEffect, useMemo } from "react";
import {
    EventType,
    type MatrixEvent,
    MatrixEventEvent,
    RelationType,
    type Room,
    RoomEvent,
    RoomStateEvent,
    ThreadEvent,
} from "matrix-js-sdk/src/matrix";
import { type TimelineItem } from "@element-hq/web-shared-components";

import { fileRunsOf, type FileRuns, NO_FILE_RUNS, sameFileRuns } from "../utils/fileRuns";
import PinningUtils from "../utils/PinningUtils";
import { useTypedEventEmitter } from "./useEventEmitter";

/** Whether the tile of a message has reactions, a thread or a pin under it. */
function hasFooter(room: Room, event: MatrixEvent): boolean {
    const reactions = room
        .getUnfilteredTimelineSet()
        .relations?.getChildEventsForEvent(event.getId()!, RelationType.Annotation, EventType.Reaction);
    return (
        // A tile keeps the room of its reactions once they are all removed, so this does not count them.
        !!reactions || !!event.getThread()?.length || PinningUtils.isPinned(room.client, event)
    );
}

/**
 * The files in a timeline that share a card; see {@link fileRunsOf}. Follows what comes and goes under them, and gives
 * the same object for as long as nothing about them changes.
 *
 * @param enabled - whether the timeline is laid out in a way that lets cards join
 */
export function useFileRuns(room: Room, items: readonly TimelineItem[], enabled: boolean): FileRuns {
    const [version, update] = useReducer((n: number) => n + 1, 0);
    const shown = useRef(NO_FILE_RUNS);

    const read = useCallback(
        (): FileRuns => (enabled ? fileRunsOf(items, (event) => hasFooter(room, event)) : NO_FILE_RUNS),
        [room, items, enabled],
    );
    const runs = useMemo(() => {
        const next = read();
        return sameFileRuns(shown.current, next) ? shown.current : next;
        // What is under the files is not in the rows, so `version` says when that changed.
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [read, version]);
    useLayoutEffect(() => {
        shown.current = runs;
    }, [runs]);

    const check = (): void => {
        if (!sameFileRuns(shown.current, read())) update();
    };
    useTypedEventEmitter(room, RoomEvent.Timeline, check);
    useTypedEventEmitter(room, RoomEvent.Redaction, check);
    useTypedEventEmitter(room, RoomEvent.LocalEchoUpdated, check);
    // An edit may add a caption, or take it away. The client tells of the edits of every message.
    useTypedEventEmitter(room.client, MatrixEventEvent.Replaced, (event: MatrixEvent) => {
        if (event.getRoomId() === room.roomId) check();
    });
    useTypedEventEmitter(room, ThreadEvent.New, check);
    useTypedEventEmitter(room, ThreadEvent.Update, check);
    useTypedEventEmitter(room, RoomStateEvent.Events, (event: MatrixEvent) => {
        if (event.getType() === EventType.RoomPinnedEvents) check();
    });
    return runs;
}
