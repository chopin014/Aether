import { EventType, type MatrixEvent, MsgType } from "matrix-js-sdk/src/matrix";
import { type FileCardPlace, type TimelineItem } from "@element-hq/web-shared-components";

/** The longest gap between two files from one person for them to count as sent together, as for pictures. */
const WINDOW_MS = 60_000;

/** A file's place among the files sent together with it. */
export interface FileInRun {
    place: FileCardPlace;
    /** Every file sent together, oldest first. */
    events: readonly MatrixEvent[];
}

/** The files that share a card with others, by their messages. */
export type FileRuns = ReadonlyMap<MatrixEvent, FileInRun>;

export const NO_FILE_RUNS: FileRuns = new Map();

/** Whether a message is a file drawn as a card with nothing under it. A caption would be between two cards. */
function isPlainFile(event: MatrixEvent): boolean {
    if (event.getType() !== EventType.RoomMessage || event.isRedacted() || event.isDecryptionFailure()) return false;
    const { msgtype, filename, body } = event.getContent();
    return msgtype === MsgType.File && (!filename || filename === body);
}

/**
 * Finds the files one person sent one after the other, which read as a single card. Each is still its own message,
 * with its own actions.
 *
 * @param items - the timeline's rows
 * @param hasFooter - whether something is drawn under a message, such as its reactions, which ends the card there
 */
export function fileRunsOf(items: readonly TimelineItem[], hasFooter: (event: MatrixEvent) => boolean): FileRuns {
    const runs = new Map<MatrixEvent, FileInRun>();
    let events: MatrixEvent[] = [];
    const close = (): void => {
        const run = events;
        events = [];
        if (run.length < 2) return;
        run.forEach((event, i) => {
            const place = i === 0 ? "first" : i === run.length - 1 ? "last" : "middle";
            runs.set(event, { place, events: run });
        });
    };
    for (const item of items) {
        const event = item.kind === "event" ? (item.event as MatrixEvent) : undefined;
        if (!event || !isPlainFile(event)) {
            close();
            continue;
        }
        const previous = events.at(-1);
        const joins =
            previous &&
            // Nothing is drawn between two rows when the second continues the first. It may have been said to before a
            // message between them could be read, so this alone does not mean that one person sent both.
            (item as Extract<TimelineItem, { kind: "event" }>).continuation &&
            event.getSender() === previous.getSender() &&
            !event.replyEventId &&
            event.getTs() - previous.getTs() <= WINDOW_MS &&
            !hasFooter(previous);
        if (!joins) close();
        events.push(event);
    }
    close();
    return runs;
}

/** Whether two sets of runs hold the same files in the same places. */
export function sameFileRuns(a: FileRuns, b: FileRuns): boolean {
    if (a.size !== b.size) return false;
    for (const [event, { events }] of a) {
        const other = b.get(event)?.events;
        if (other?.length !== events.length || events.some((each, i) => each !== other[i])) return false;
    }
    return true;
}
