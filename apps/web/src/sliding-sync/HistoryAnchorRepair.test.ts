// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    EventTimeline,
    EventTimelineSet,
    EventType,
    type MatrixClient,
    MatrixError,
    MatrixEvent,
    Room,
    TimelineWindow,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { createClientWithCreds } from "../utils/createMatrixClient";
import { HistoryAnchorRepair } from "./HistoryAnchorRepair";

const userId = "@alice:example.org";
const roomId = "!room:example.org";

const event = (id: string, type: string = EventType.RoomMessage): MatrixEvent =>
    new MatrixEvent({
        type,
        sender: userId,
        room_id: roomId,
        event_id: id,
        origin_server_ts: 1,
        content: type === EventType.RoomMessage ? { msgtype: "m.text", body: id } : {},
        ...(type === EventType.RoomCreate && { state_key: "" }),
    });

describe("HistoryAnchorRepair", () => {
    afterEach(() => vi.restoreAllMocks());

    /** A joined room whose restored main timeline starts at `$anchor` with no token before it. */
    async function setup(first = event("$anchor")) {
        const client = createClientWithCreds({ homeserverUrl: "https://example.org", userId, accessToken: "token" });
        client.pushRules = { global: {} };
        const room = new Room(roomId, client, userId);
        room.updateMyMembership(KnownMembership.Join);
        vi.spyOn(client, "getRoom").mockImplementation((id) => (id === roomId ? room : null));
        await room.addLiveEvents([first, event("$later")], { addToState: false });
        const timeline = room.getLiveTimeline();
        timeline.setPaginationToken(null, EventTimeline.BACKWARDS);
        let current = true;
        const onLeft = vi.fn();
        const repair = new HistoryAnchorRepair(client, new Map([[roomId, "$anchor"]]), () => current, onLeft);
        const token = vi.spyOn(client, "getBackwardsTokenBefore").mockResolvedValue("found");
        return { client, room, timeline, repair, token, onLeft, stop: () => (current = false) };
    }

    it("repairs the restored main timeline that starts at its anchor", async () => {
        const { repair, timeline, token } = await setup();
        expect(repair.canRepair(timeline)).toBe(true);
        await repair.repair(timeline);
        expect(token).toHaveBeenCalledWith(roomId, "$anchor");
        expect(timeline.getPaginationToken(EventTimeline.BACKWARDS)).toBe("found");
        // Used once: the timeline reads history from its token from now on.
        timeline.setPaginationToken(null, EventTimeline.BACKWARDS);
        expect(repair.canRepair(timeline)).toBe(false);
    });

    it.each<[string, (fixture: Awaited<ReturnType<typeof setup>>) => EventTimeline]>([
        [
            "a timeline of another timeline set, such as a thread's",
            ({ room }) => {
                const other = new EventTimeline(new EventTimelineSet(room, {}));
                other.addEvent(event("$anchor"), { toStartOfTimeline: false, addToState: false });
                return other;
            },
        ],
        [
            "a room the user is no longer in",
            ({ room, timeline }) => {
                room.updateMyMembership(KnownMembership.Leave);
                return timeline;
            },
        ],
        [
            "a timeline that has a token",
            ({ timeline }) => {
                timeline.setPaginationToken("own", EventTimeline.BACKWARDS);
                return timeline;
            },
        ],
        [
            "a timeline with an older one before it",
            ({ room, timeline }) => {
                timeline.setNeighbouringTimeline(
                    new EventTimeline(room.getUnfilteredTimelineSet()),
                    EventTimeline.BACKWARDS,
                );
                return timeline;
            },
        ],
        [
            "a connection that is no longer the one resumed",
            ({ stop, timeline }) => {
                stop();
                return timeline;
            },
        ],
    ])("does not repair %s", async (_, make) => {
        const fixture = await setup();
        expect(fixture.repair.canRepair(make(fixture))).toBe(false);
    });

    it.each([
        ["starts elsewhere", event("$other")],
        ["starts at the room's creation", event("$anchor", EventType.RoomCreate)],
    ])("does not repair a timeline that %s", async (_, first) => {
        const { repair, timeline } = await setup(first);
        expect(repair.canRepair(timeline)).toBe(false);
    });

    it("does not repair an empty timeline", async () => {
        const { repair, room } = await setup();
        expect(repair.canRepair(new EventTimeline(room.getUnfilteredTimelineSet()))).toBe(false);
    });

    it("stays bound to the first timeline it repairs for a room", async () => {
        const { repair, room, timeline } = await setup();
        expect(repair.canRepair(timeline)).toBe(true);
        // Such as after the timeline was reset: a new timeline starting at the same event is not the restored one.
        const other = new EventTimeline(room.getUnfilteredTimelineSet());
        other.addEvent(event("$anchor"), { toStartOfTimeline: false, addToState: false });
        expect(repair.canRepair(other)).toBe(false);
    });

    it("asks once for readers at the same time", async () => {
        const { repair, timeline, token } = await setup();
        await Promise.all([repair.repair(timeline), repair.repair(timeline)]);
        expect(token).toHaveBeenCalledOnce();
    });

    it("drops a token found for a timeline that changed meanwhile", async () => {
        const { repair, timeline, token } = await setup();
        const found = Promise.withResolvers<string>();
        token.mockReturnValue(found.promise);
        const repairing = repair.repair(timeline);
        timeline.setPaginationToken("own", EventTimeline.BACKWARDS);
        found.resolve("found");
        await repairing;
        expect(timeline.getPaginationToken(EventTimeline.BACKWARDS)).toBe("own");
    });

    it("keeps the anchor when the token cannot be found, so a later back-page tries again", async () => {
        const { repair, timeline, token } = await setup();
        token.mockRejectedValueOnce(new Error("offline"));
        await expect(repair.repair(timeline)).rejects.toThrow("offline");
        expect(repair.canRepair(timeline)).toBe(true);
        await repair.repair(timeline);
        expect(timeline.getPaginationToken(EventTimeline.BACKWARDS)).toBe("found");
    });

    describe("when the server will not serve the anchor", () => {
        const refused = (status: number): MatrixError =>
            new MatrixError({ errcode: status === 404 ? "M_NOT_FOUND" : "M_FORBIDDEN" }, status);

        it.each([404, 403])(
            "rebuilds a still-joined room's live timeline once, never asking for the anchor again (%s)",
            async (status) => {
                const { client, room, repair, timeline, token, onLeft } = await setup();
                token.mockRejectedValue(refused(status));
                const joined = vi.spyOn(client, "getJoinedRooms").mockResolvedValue({ joined_rooms: [roomId] });
                const rebuilt = Promise.withResolvers<void>();
                const refresh = vi.spyOn(room, "refreshLiveTimeline").mockReturnValue(rebuilt.promise);

                const repairing = repair.repair(timeline);
                await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
                // Until the timeline is rebuilt, its history is unresolved rather than ending at the anchor.
                expect(repair.canRepair(timeline)).toBe(true);
                rebuilt.resolve();
                await repairing;

                expect(repair.canRepair(timeline)).toBe(false);
                await repair.repair(timeline);
                expect(token).toHaveBeenCalledOnce();
                expect(joined).toHaveBeenCalledOnce();
                expect(refresh).toHaveBeenCalledOnce();
                expect(onLeft).not.toHaveBeenCalled();
            },
        );

        it("drops a room the user is no longer in", async () => {
            const { client, room, repair, timeline, token, onLeft } = await setup();
            token.mockRejectedValue(refused(403));
            vi.spyOn(client, "getJoinedRooms").mockResolvedValue({ joined_rooms: [] });
            const refresh = vi.spyOn(room, "refreshLiveTimeline");
            await repair.repair(timeline);
            expect(onLeft).toHaveBeenCalledWith(roomId);
            expect(refresh).not.toHaveBeenCalled();
            expect(repair.canRepair(timeline)).toBe(false);
        });

        it("checks the membership again on a later back-page when it could not, without asking for the anchor", async () => {
            const { client, room, repair, timeline, token } = await setup();
            token.mockRejectedValue(refused(404));
            const joined = vi.spyOn(client, "getJoinedRooms").mockRejectedValueOnce(new Error("offline"));
            const refresh = vi.spyOn(room, "refreshLiveTimeline").mockResolvedValue();
            await expect(repair.repair(timeline)).rejects.toThrow("offline");
            expect(repair.canRepair(timeline)).toBe(true);

            joined.mockResolvedValue({ joined_rooms: [roomId] });
            await repair.repair(timeline);
            expect(token).toHaveBeenCalledOnce();
            expect(refresh).toHaveBeenCalledOnce();
        });

        it("keeps history unresolved when the rebuild fails, and rebuilds on a later back-page after a wait", async () => {
            vi.useFakeTimers({ toFake: ["Date"] });
            const { client, room, repair, timeline, token } = await setup();
            token.mockRejectedValue(refused(404));
            vi.spyOn(client, "getJoinedRooms").mockResolvedValue({ joined_rooms: [roomId] });
            // The real rebuild: it empties the live timeline first, then asks for the latest event's context.
            const context = vi.spyOn(client, "getEventTimeline").mockRejectedValue(new Error("offline"));
            const latest = vi.spyOn(client, "getLatestTimeline");
            const window = new TimelineWindow(client as MatrixClient, room.getUnfilteredTimelineSet());
            (client as unknown as { clientOpts: object }).clientOpts = { timelineHistoryRepair: repair };

            await expect(repair.repair(timeline)).rejects.toThrow("offline");
            expect(context).toHaveBeenCalledOnce();
            const emptied = room.getLiveTimeline();
            expect(emptied).not.toBe(timeline);
            expect(emptied.getEvents()).toHaveLength(0);
            // The emptied timeline's history is unresolved, not the start of the room.
            await window.load(undefined, 10);
            expect(window.canPaginate(EventTimeline.BACKWARDS)).toBe(true);

            // Too soon: no request.
            await expect(repair.repair(emptied)).rejects.toThrow("tried again");
            expect(latest).not.toHaveBeenCalled();

            vi.setSystemTime(Date.now() + 5_000);
            const rebuilt = new EventTimeline(room.getUnfilteredTimelineSet());
            rebuilt.addEvent(event("$later"), { toStartOfTimeline: false, addToState: false });
            rebuilt.setPaginationToken("older", EventTimeline.BACKWARDS);
            latest.mockResolvedValue(rebuilt);
            await repair.repair(emptied);
            expect(latest).toHaveBeenCalledOnce();
            expect(room.getLiveTimeline()).toBe(rebuilt);
            expect(repair.canRepair(rebuilt)).toBe(false);
            expect(token).toHaveBeenCalledOnce();
            vi.useRealTimers();
        });
    });

    it("lets a timeline window read history past the lost token", async () => {
        const { client, room, repair } = await setup();
        (client as unknown as { clientOpts: object }).clientOpts = { timelineHistoryRepair: repair };
        const paginate = vi.spyOn(client, "paginateEventTimeline").mockResolvedValue(false);
        const window = new TimelineWindow(client as MatrixClient, room.getUnfilteredTimelineSet());
        await window.load(undefined, 10);
        expect(window.canPaginate(EventTimeline.BACKWARDS)).toBe(true);
        await window.paginate(EventTimeline.BACKWARDS, 10);
        expect(paginate).toHaveBeenCalledOnce();
        expect(paginate.mock.calls[0][0].getPaginationToken(EventTimeline.BACKWARDS)).toBe("found");
    });
});
