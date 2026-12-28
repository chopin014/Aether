// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "test-utils-rtl";
import {
    EventType,
    type MatrixClient,
    MatrixEvent,
    MatrixEventEvent,
    RelationType,
    Room,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";
import { type TimelineItem } from "@element-hq/web-shared-components";
import { stubClient } from "test-utils";

import { useFileRuns } from "./useFileRuns";
import PinningUtils from "../utils/PinningUtils";

const roomId = "!room:server";

describe("useFileRuns", () => {
    let client: MatrixClient;
    let room: Room;
    let events: MatrixEvent[];

    const rowsOf = (events: MatrixEvent[]): TimelineItem[] =>
        events.map((event, i) => ({
            kind: "event",
            key: event.getId()!,
            event,
            continuation: i > 0,
            lastInSection: false,
        }));

    const makeEvent = (type: string, id: string, content: object): MatrixEvent =>
        new MatrixEvent({ type, sender: "@ana:x", room_id: roomId, event_id: id, origin_server_ts: 0, content });

    beforeEach(() => {
        client = stubClient();
        room = new Room(roomId, client, "@ana:x");
        vi.mocked(client.getRoom).mockReturnValue(room);
        events = ["$a", "$b", "$c"].map((id) =>
            makeEvent(EventType.RoomMessage, id, { msgtype: "m.file", body: "a.zip", url: "mxc://x/a" }),
        );
    });

    const places = (runs: ReturnType<typeof useFileRuns>): Array<string | undefined> =>
        events.map((event) => runs.get(event)?.place);

    it("joins the files, only where the layout lets it", () => {
        const items = rowsOf(events);
        const { result, rerender } = renderHook(({ on }) => useFileRuns(room, items, on), {
            initialProps: { on: true },
        });
        expect(places(result.current)).toEqual(["first", "middle", "last"]);
        rerender({ on: false });
        expect(result.current.size).toBe(0);
    });

    it("gives the same answer for new rows with the same files", () => {
        const { result, rerender } = renderHook(({ items }) => useFileRuns(room, items, true), {
            initialProps: { items: rowsOf(events) },
        });
        const before = result.current;
        rerender({ items: rowsOf(events) });
        expect(result.current).toBe(before);
        rerender({ items: rowsOf(events.slice(0, 2)) });
        expect(places(result.current)).toEqual(["first", "last", undefined]);
    });

    it("ends the card at a file as soon as it gets a reaction", async () => {
        const items = rowsOf(events);
        const { result } = renderHook(() => useFileRuns(room, items, true));
        await act(async () => {
            await room.addLiveEvents(
                [
                    ...events,
                    makeEvent(EventType.Reaction, "$r", {
                        "m.relates_to": { rel_type: RelationType.Annotation, event_id: "$b", key: "👍" },
                    }),
                ],
                { addToState: false },
            );
        });
        expect(places(result.current)).toEqual(["first", "last", undefined]);
    });

    it("splits the card when an edit gives a file a caption", () => {
        const items = rowsOf(events);
        const { result } = renderHook(() => useFileRuns(room, items, true));
        const content = { msgtype: "m.file", body: "Read this first", filename: "a.zip", url: "mxc://x/a" };
        act(() => {
            events[0].makeReplaced(
                makeEvent(EventType.RoomMessage, "$edit", {
                    ...content,
                    "m.new_content": content,
                    "m.relates_to": { rel_type: RelationType.Replace, event_id: "$a" },
                }),
            );
            // As the client does for the messages it makes.
            client.emit(MatrixEventEvent.Replaced, events[0]);
        });
        expect(places(result.current)).toEqual([undefined, "first", "last"]);
    });

    it("ends the card at a file that is pinned", () => {
        const items = rowsOf(events);
        const { result } = renderHook(() => useFileRuns(room, items, true));
        vi.spyOn(PinningUtils, "isPinned").mockImplementation((_client, event) => event === events[0]);
        act(() => {
            room.emit(RoomEvent.LocalEchoUpdated, events[0], room);
        });
        expect(places(result.current)).toEqual([undefined, "first", "last"]);
    });
});
