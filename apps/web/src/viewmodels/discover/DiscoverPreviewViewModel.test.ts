/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JoinRule, RoomType, type IPublicRoomsChunkRoom, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import { CRAWLER_REPORT_URL, DiscoverPreviewViewModel, type DiscoverPreviewTarget } from "./DiscoverPreviewViewModel";
import { MatrixDispatcher } from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import SettingsStore from "../../settings/SettingsStore";
import { listServerChildren } from "../../utils/servers/serverChannels";

vi.mock("../../utils/servers/serverChannels", () => ({ listServerChildren: vi.fn() }));

function target(overrides: Partial<IPublicRoomsChunkRoom> = {}, fromCrawler = false): DiscoverPreviewTarget {
    const room: IPublicRoomsChunkRoom = {
        room_id: "!games:example.org",
        name: "Games",
        topic: "  Play together  ",
        canonical_alias: "#games:example.org",
        num_joined_members: 120,
        world_readable: true,
        guest_can_join: false,
        join_rule: JoinRule.Public,
        room_type: RoomType.Space,
        ...overrides,
    };
    return {
        room,
        entry: { roomId: room.room_id, name: room.name!, memberCount: 120, joined: false },
        viaServers: ["example.org"],
        fromCrawler,
    };
}

/** Lets awaited requests settle. */
async function settle(): Promise<void> {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("DiscoverPreviewViewModel", () => {
    let client: MatrixClient;
    let dispatcher: MatrixDispatcher;
    let onFinished: ReturnType<typeof vi.fn<() => void>>;
    let fetch: ReturnType<typeof vi.fn<typeof window.fetch>>;
    let vm: DiscoverPreviewViewModel | undefined;

    function create(t: DiscoverPreviewTarget): DiscoverPreviewViewModel {
        vm = new DiscoverPreviewViewModel({ client, target: t, onFinished, dispatcher, fetch });
        return vm;
    }

    beforeEach(() => {
        client = stubClient();
        dispatcher = new MatrixDispatcher();
        onFinished = vi.fn<() => void>();
        fetch = vi.fn<typeof window.fetch>().mockResolvedValue(new Response(null, { status: 200 }));
        vi.mocked(listServerChildren).mockResolvedValue({ channels: [], subservers: [] } as unknown as Awaited<
            ReturnType<typeof listServerChildren>
        >);
        vi.spyOn(SettingsStore, "getValue").mockReturnValue(false);
    });

    afterEach(() => {
        vm?.dispose();
        vi.restoreAllMocks();
    });

    it("describes the community from its directory entry", () => {
        const model = create(target({ room_type: undefined, world_readable: false }));
        expect(model.getSnapshot()).toMatchObject({
            isSpace: false,
            topic: "Play together",
            channels: [],
            channelsStatus: "ready",
            canLookAround: false,
            askToJoin: false,
            report: "closed",
        });
        expect(listServerChildren).not.toHaveBeenCalled();
    });

    it("lists a Space's first channels and counts the rest", async () => {
        const channels = Array.from({ length: 13 }, (_, i) => ({
            roomId: `!c${i}`,
            name: `c${i}`,
            kind: i === 1 ? "voice" : "text",
        }));
        vi.mocked(listServerChildren).mockResolvedValue({
            channels,
            subservers: [{ roomId: "!sub", name: "Sub" }],
        } as unknown as Awaited<ReturnType<typeof listServerChildren>>);
        const model = create(target());
        expect(model.getSnapshot().channelsStatus).toBe("loading");
        await settle();
        expect(listServerChildren).toHaveBeenCalledWith(client, "!games:example.org");
        expect(model.getSnapshot().channels).toHaveLength(12);
        expect(model.getSnapshot().channels[1]).toEqual({ roomId: "!c1", name: "c1", kind: "voice" });
        expect(model.getSnapshot()).toMatchObject({ moreChannels: 2, channelsStatus: "ready" });
    });

    it("says channels show after joining when the Space cannot be listed", async () => {
        vi.mocked(listServerChildren).mockRejectedValue(new Error("forbidden"));
        const model = create(target());
        await settle();
        expect(model.getSnapshot().channelsStatus).toBe("unavailable");

        vi.mocked(listServerChildren).mockResolvedValue({ channels: [], subservers: [] } as unknown as Awaited<
            ReturnType<typeof listServerChildren>
        >);
        const empty = create(target());
        await settle();
        expect(empty.getSnapshot().channelsStatus).toBe("unavailable");
        model.dispose();
    });

    it("joins through the directory's servers and closes", () => {
        const dispatch = vi.spyOn(dispatcher, "dispatch");
        create(target()).join();
        expect(dispatch).toHaveBeenCalledWith({
            action: Action.ViewRoom,
            room_id: "!games:example.org",
            room_alias: "#games:example.org",
            via_servers: ["example.org"],
            oob_data: { name: "Games", avatarUrl: undefined, roomType: RoomType.Space },
            metricsTrigger: "RoomDirectory",
            auto_join: true,
        });
        expect(onFinished).toHaveBeenCalled();
    });

    it("opens the request form for communities that need approval", () => {
        vi.mocked(SettingsStore.getValue).mockReturnValue(true);
        const dispatch = vi.spyOn(dispatcher, "dispatch");
        const model = create(target({ join_rule: JoinRule.Knock }));
        expect(model.getSnapshot().askToJoin).toBe(true);
        model.join();
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ action: Action.ViewRoom, should_peek: false }));
        expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ auto_join: true }));
        expect(dispatch).toHaveBeenCalledWith({ action: Action.PromptAskToJoin });
    });

    it("looks around only when the history is public", () => {
        const dispatch = vi.spyOn(dispatcher, "dispatch");
        create(target({ world_readable: false })).lookAround();
        expect(dispatch).not.toHaveBeenCalled();
        create(target()).lookAround();
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ should_peek: true }));
        expect(onFinished).toHaveBeenCalledTimes(1);
    });

    it("closes", () => {
        create(target()).close();
        expect(onFinished).toHaveBeenCalled();
    });

    it("writes, cancels and refuses too-short reports", async () => {
        const model = create(target());
        model.startReport();
        model.setReportReason("bad");
        expect(model.getSnapshot()).toMatchObject({ report: "editing", reportReason: "bad" });
        await model.sendReport();
        expect(client.reportRoom).not.toHaveBeenCalled();
        model.cancelReport();
        expect(model.getSnapshot()).toMatchObject({ report: "closed", reportReason: "" });
    });

    it("reports to the homeserver only for communities it did not crawl", async () => {
        vi.mocked(client.reportRoom).mockResolvedValue({});
        const model = create(target());
        model.startReport();
        model.setReportReason("  spam everywhere ");
        await model.sendReport();
        expect(client.reportRoom).toHaveBeenCalledWith("!games:example.org", "spam everywhere");
        expect(fetch).not.toHaveBeenCalled();
        expect(model.getSnapshot().report).toBe("sent");
    });

    it("also reports crawled communities to the crawler, and counts either one accepting it", async () => {
        vi.mocked(client.reportRoom).mockRejectedValue(new Error("unsupported"));
        const model = create(target({}, true));
        model.startReport();
        model.setReportReason("scam links");
        await model.sendReport();
        expect(fetch).toHaveBeenCalledWith(CRAWLER_REPORT_URL + "!games%3Aexample.org", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason: "scam links", no_msc1929: false }),
        });
        expect(model.getSnapshot().report).toBe("sent");
    });

    it("says a report failed when nobody accepted it, and allows another try", async () => {
        vi.mocked(client.reportRoom).mockRejectedValue(new Error("offline"));
        fetch.mockResolvedValue(new Response(null, { status: 429 }));
        const model = create(target({}, true));
        model.startReport();
        model.setReportReason("scam links");
        const sending = model.sendReport();
        expect(model.getSnapshot().report).toBe("sending");
        await model.sendReport();
        await sending;
        expect(client.reportRoom).toHaveBeenCalledTimes(1);
        expect(model.getSnapshot().report).toBe("failed");
    });
});
