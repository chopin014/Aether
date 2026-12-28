import { describe, expect, it } from "vitest";
import { MatrixEvent } from "matrix-js-sdk/src/matrix";
import { type TimelineItem } from "@element-hq/web-shared-components";

import { fileRunsOf, sameFileRuns } from "./fileRuns";

let count = 0;
function file(ts: number, content: Record<string, unknown> = {}, sender = "@ana:x"): MatrixEvent {
    return new MatrixEvent({
        type: "m.room.message",
        event_id: `$${count++}`,
        room_id: "!room:x",
        sender,
        origin_server_ts: ts,
        content: { msgtype: "m.file", body: "a.zip", url: "mxc://x/a", ...content },
    });
}

function rows(events: MatrixEvent[], continuation = true): TimelineItem[] {
    return events.map((event, i) => ({
        kind: "event",
        key: event.getId()!,
        event,
        continuation: i > 0 && continuation,
        lastInSection: false,
    }));
}

const none = (): boolean => false;

function placesOf(items: TimelineItem[], hasFooter: (event: MatrixEvent) => boolean = none): Array<string | undefined> {
    const runs = fileRunsOf(items, hasFooter);
    return items.map((item) => (item.kind === "event" ? runs.get(item.event as MatrixEvent)?.place : undefined));
}

describe("fileRunsOf", () => {
    it("joins files sent one after the other", () => {
        const events = [file(0), file(1000), file(2000)];
        const runs = fileRunsOf(rows(events), none);
        expect(events.map((event) => runs.get(event)?.place)).toEqual(["first", "middle", "last"]);
        expect(runs.get(events[0])?.events).toEqual(events);
    });

    it("leaves a file on its own alone", () => {
        expect(fileRunsOf(rows([file(0)]), none).size).toBe(0);
    });

    it("does not join files sent long after one another, or in rows that do not continue", () => {
        expect(placesOf(rows([file(0), file(61_000)]))).toEqual([undefined, undefined]);
        expect(placesOf(rows([file(0), file(1000)], false))).toEqual([undefined, undefined]);
    });

    it("does not join files of two people, whatever the rows say", () => {
        const events = [file(0), file(1000, {}, "@bia:x"), file(2000, {}, "@bia:x")];
        expect(placesOf(rows(events))).toEqual([undefined, "first", "last"]);
    });

    it("does not reach over anything between two files", () => {
        const [a, b] = rows([file(0), file(1000)]);
        const marker: TimelineItem = { kind: "read-marker", key: "read-marker" };
        expect(placesOf([a, marker, b])).toEqual([undefined, undefined, undefined]);
        const text = file(500, { msgtype: "m.text" });
        expect(placesOf(rows([file(0), text, file(1000)]))).toEqual([undefined, undefined, undefined]);
    });

    it("keeps files with a caption, and replies after the first, on their own", () => {
        const captioned = file(1000, { filename: "a.zip", body: "Look at this" });
        expect(placesOf(rows([file(0), captioned, file(2000)]))).toEqual([undefined, undefined, undefined]);
        const reply = { "m.relates_to": { "m.in_reply_to": { event_id: "$other" } } };
        expect(placesOf(rows([file(0), file(1000, reply), file(2000)]))).toEqual([undefined, "first", "last"]);
    });

    it("ends the card at a file with something under it", () => {
        const events = [file(0), file(1000), file(2000), file(3000)];
        expect(placesOf(rows(events), (event) => event === events[1])).toEqual(["first", "last", "first", "last"]);
    });
});

describe("sameFileRuns", () => {
    it("tells whether anything changed", () => {
        const events = [file(0), file(1000), file(2000)];
        const runs = fileRunsOf(rows(events), none);
        expect(sameFileRuns(runs, fileRunsOf(rows(events), none))).toBe(true);
        expect(sameFileRuns(runs, fileRunsOf(rows(events.slice(1)), none))).toBe(false);
        const others = fileRunsOf(rows([file(0), file(1000), file(2000)]), none);
        expect(sameFileRuns(runs, others)).toBe(false);
    });
});
