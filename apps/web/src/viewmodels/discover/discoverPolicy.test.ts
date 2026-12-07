/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { Room, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import {
    banListAliases,
    banRulesFromState,
    DEFAULT_BAN_LISTS,
    globToRegExp,
    isBanned,
    loadBanLists,
} from "./discoverPolicy";
import SdkConfig from "../../SdkConfig";

afterEach(() => {
    SdkConfig.reset();
    vi.restoreAllMocks();
});

describe("banListAliases", () => {
    it("offers the default lists unless config names others", () => {
        expect(banListAliases()).toEqual(DEFAULT_BAN_LISTS);
        SdkConfig.put({ room_directory: { ban_lists: ["#mine:example.org", 3 as unknown as string] } });
        expect(banListAliases()).toEqual(["#mine:example.org"]);
    });
});

describe("globToRegExp", () => {
    it("matches whole strings with * and ? and no other special characters", () => {
        expect(globToRegExp("*.example.org").test("chat.example.org")).toBe(true);
        expect(globToRegExp("*.example.org").test("example.org")).toBe(false);
        expect(globToRegExp("ba?.example").test("BAD.example")).toBe(true);
        expect(globToRegExp("a.b").test("axb")).toBe(false);
        expect(globToRegExp("(x)+").test("(x)+")).toBe(true);
        expect(globToRegExp("bad.example").test("notbad.example")).toBe(false);
    });
});

describe("banRulesFromState", () => {
    it("keeps ban rules for rooms and servers under every known event type", () => {
        const rules = banRulesFromState([
            { type: "m.policy.rule.room", content: { entity: "!spam:example.org", recommendation: "m.ban" } },
            {
                type: "org.matrix.mjolnir.rule.room",
                content: { entity: "#scam:*", recommendation: "org.matrix.mjolnir.ban" },
            },
            { type: "m.policy.rule.server", content: { entity: "*.bad.example", recommendation: "m.ban" } },
            { type: "m.room.rule.server", content: { entity: "evil.example", recommendation: "m.ban" } },
            // Ignored: other recommendations, user rules, removed rules and malformed ones.
            { type: "m.policy.rule.server", content: { entity: "meh.example", recommendation: "m.takedown?" } },
            { type: "m.policy.rule.user", content: { entity: "@bad:example.org", recommendation: "m.ban" } },
            { type: "m.policy.rule.room", content: {} },
            { type: "m.policy.rule.room", content: { entity: "", recommendation: "m.ban" } },
            { type: "m.policy.rule.room" },
        ]);
        expect(rules.rooms.map(String)).toEqual([
            String(globToRegExp("!spam:example.org")),
            String(globToRegExp("#scam:*")),
        ]);
        expect(rules.servers).toHaveLength(2);
    });
});

describe("isBanned", () => {
    const rules = banRulesFromState([
        { type: "m.policy.rule.room", content: { entity: "#scam:*", recommendation: "m.ban" } },
        { type: "m.policy.rule.server", content: { entity: "*.bad.example", recommendation: "m.ban" } },
    ]);

    it("matches the room's address, ID or either one's server", () => {
        expect(isBanned(rules, { room_id: "!a:fine.example", canonical_alias: "#scam:fine.example" })).toBe(true);
        expect(isBanned(rules, { room_id: "!a:chat.bad.example" })).toBe(true);
        expect(isBanned(rules, { room_id: "!a:fine.example", canonical_alias: "#a:www.bad.example" })).toBe(true);
        expect(isBanned(rules, { room_id: "!a:fine.example", canonical_alias: "#a:fine.example" })).toBe(false);
        // Room version 12 IDs have no server.
        expect(isBanned(rules, { room_id: "!abcdef" })).toBe(false);
    });
});

describe("loadBanLists", () => {
    function setUp(): MatrixClient {
        SdkConfig.put({
            room_directory: {
                ban_lists: ["#joined:example.org", "#other:example.org", "#gone:example.org", "#broken:example.org"],
            },
        });
        const client = stubClient();
        const ids: Record<string, string> = {
            "#joined:example.org": "!joined:example.org",
            "#other:example.org": "!other:example.org",
            "#broken:example.org": "!broken:example.org",
        };
        vi.mocked(client.getRoomIdForAlias).mockImplementation(async (alias: string) => {
            if (!ids[alias]) throw new Error("unknown alias");
            return { room_id: ids[alias], servers: [] };
        });
        vi.mocked(client.getRoom).mockImplementation((roomId) => {
            if (roomId !== "!joined:example.org" && roomId !== "!broken:example.org") return null;
            const room = new Room(roomId!, client, client.getSafeUserId());
            vi.spyOn(room, "getMyMembership").mockReturnValue("join");
            return room;
        });
        client.roomState = vi.fn(async (roomId: string) => {
            if (roomId === "!broken:example.org") throw new Error("forbidden");
            return [{ type: "m.policy.rule.server", content: { entity: "bad.example", recommendation: "m.ban" } }];
        }) as unknown as MatrixClient["roomState"];
        return client;
    }

    it("uses only the lists the user has joined and can read", async () => {
        const client = setUp();
        const { lists, rules } = await loadBanLists(client);
        expect(lists).toEqual([
            { alias: "#joined:example.org", roomId: "!joined:example.org", inUse: true },
            { alias: "#other:example.org", roomId: "!other:example.org", inUse: false },
            { alias: "#gone:example.org", inUse: false },
            { alias: "#broken:example.org", roomId: "!broken:example.org", inUse: false },
        ]);
        expect(client.roomState).not.toHaveBeenCalledWith("!other:example.org");
        expect(isBanned(rules, { room_id: "!x:bad.example" })).toBe(true);
    });
});
