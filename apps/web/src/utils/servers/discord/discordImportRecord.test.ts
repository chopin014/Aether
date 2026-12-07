/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { type Room } from "matrix-js-sdk/src/matrix";

import {
    DiscordImportTooLargeError,
    findImportedChannels,
    hasUnfinishedDiscordImport,
    makeDiscordImportRecord,
    makeDiscordImportRolesRecord,
    MAX_RECORD_BYTES,
    readDiscordImportRecord,
} from "./discordImportRecord";
import { type DiscordImportPlan, type PlannedChannel } from "./discordImportPlan";

const CATEGORY = "c_00000000-0000-4000-8000-00000000a0a0";
const SKIPPED = { slowMode: 1, ageRestricted: 0, userLimit: 0, bitrate: 0, unsupported: 2 };

function channel(overrides: Partial<PlannedChannel> = {}): PlannedChannel {
    return {
        key: "2",
        name: "general",
        kind: "text",
        source: "text",
        category: "1",
        rank: "V",
        private: false,
        readOnly: false,
        ...overrides,
    };
}

function plan(channels: PlannedChannel[], roles: DiscordImportPlan["roles"] = []): DiscordImportPlan {
    return {
        code: "abc",
        name: "Club",
        categories: [{ key: "1", name: "Text", rank: "V" }],
        channels,
        roles,
        skipped: SKIPPED,
    };
}

/** A Space whose state holds the given events, by type and state key. */
function space(state: Record<string, Record<string, unknown>>, roomId = "!space:x"): Room {
    return {
        roomId,
        currentState: {
            getStateEvents: (type: string, stateKey: string) => {
                const content = state[`${type}|${stateKey}`];
                return content ? { getContent: () => content } : null;
            },
        },
    } as unknown as Room;
}

describe("discordImportRecord", () => {
    it("records the plan with the new categories' ids", () => {
        const record = makeDiscordImportRecord(
            plan([
                channel({ topic: "Say hi" }),
                channel({ key: "3", name: "news", source: "announcement", readOnly: true, rank: "l" }),
                channel({ key: "4", name: "Lounge", kind: "voice", source: "voice", category: null, private: true }),
            ]),
            "community",
            new Map([["1", CATEGORY]]),
        );
        expect(record).toEqual({
            v: 1,
            code: "abc",
            audience: "community",
            status: "running",
            categories: [{ key: "1", id: CATEGORY, name: "Text" }],
            channels: [
                {
                    key: "2",
                    name: "general",
                    topic: "Say hi",
                    kind: "text",
                    category: "1",
                    order: "V",
                },
                {
                    key: "3",
                    name: "news",
                    kind: "text",
                    source: "announcement",
                    category: "1",
                    order: "l",
                    read_only: true,
                },
                {
                    key: "4",
                    name: "Lounge",
                    kind: "voice",
                    category: null,
                    order: "V",
                    private: true,
                },
            ],
            skipped: SKIPPED,
        });
    });

    it("drops topics from the end to fit, and refuses a template that cannot fit", () => {
        const long = Array.from({ length: 20 }, (_, i) => channel({ key: String(i), topic: "t".repeat(4000) }));
        const record = makeDiscordImportRecord(plan(long), "friends", new Map([["1", CATEGORY]]));
        expect(new TextEncoder().encode(JSON.stringify(record)).length).toBeLessThanOrEqual(MAX_RECORD_BYTES);
        expect(record.channels[0].topic).toBeDefined();
        expect(record.channels.at(-1)!.topic).toBeUndefined();

        const large = Array.from({ length: 500 }, (_, i) =>
            channel({ key: String(i + 100), name: `channel-name-${i}`, rank: "zz" }),
        );
        expect(makeDiscordImportRecord(plan(large), "friends", new Map([["1", CATEGORY]])).channels).toHaveLength(500);

        const many = Array.from({ length: 1000 }, (_, i) => channel({ key: String(i), name: "n".repeat(100) }));
        expect(() => makeDiscordImportRecord(plan(many), "friends", new Map())).toThrow(DiscordImportTooLargeError);
    });

    it("keeps the roles as Discord sent them, leaving out the last ones if there are too many", () => {
        const role = (id: number) => ({
            id: String(id),
            name: "r",
            permissions: "0",
            raw: { id, name: "r".repeat(400) },
        });
        expect(makeDiscordImportRolesRecord(plan([], [role(0), role(1)]))).toEqual({
            v: 1,
            roles: [role(0).raw, role(1).raw],
        });
        const many = makeDiscordImportRolesRecord(
            plan(
                [],
                Array.from({ length: 250 }, (_, i) => role(i)),
            ),
        );
        expect(many.truncated).toBe(true);
        expect(many.roles.length).toBeGreaterThan(100);
        expect(many.roles.length).toBeLessThan(250);
    });

    it("reads a record back from the Space", () => {
        const record = makeDiscordImportRecord(plan([channel()]), "friends", new Map([["1", CATEGORY]]));
        const content = JSON.parse(JSON.stringify(record));
        expect(readDiscordImportRecord(space({ "io.aether.import.discord|": content }))).toEqual(record);
        expect(hasUnfinishedDiscordImport(space({ "io.aether.import.discord|": content }))).toBe(true);
        expect(hasUnfinishedDiscordImport(space({ "io.aether.import.discord|": { ...content, status: "done" } }))).toBe(
            false,
        );
    });

    it.each([
        ["no record", undefined],
        ["no channels", { audience: "friends" }],
        ["an unknown audience", { audience: "everyone", channels: [] }],
        [
            "a channel without a name",
            { audience: "friends", channels: [{ key: "1", kind: "text", category: null, order: "V" }] },
        ],
        [
            "a channel of another kind",
            { audience: "friends", channels: [{ key: "1", name: "a", kind: "stage", category: null, order: "V" }] },
        ],
        [
            "a channel in a malformed category",
            { audience: "friends", channels: [{ key: "1", name: "a", kind: "text", category: 5, order: "V" }] },
        ],
        [
            "a channel with a bad order",
            { audience: "friends", channels: [{ key: "1", name: "a", kind: "text", category: null, order: "V0" }] },
        ],
    ])("reads nothing from a record with %s", (_, content) => {
        const state: Record<string, Record<string, unknown>> = content ? { "io.aether.import.discord|": content } : {};
        expect(readDiscordImportRecord(space(state))).toBeUndefined();
        expect(hasUnfinishedDiscordImport(space(state))).toBe(false);
    });

    it("reads an older or partial record with defaults", () => {
        expect(
            readDiscordImportRecord(
                space({
                    "io.aether.import.discord|": {
                        audience: "friends",
                        categories: [
                            { key: "1", id: CATEGORY, name: "A" },
                            { key: "2", id: "bad", name: "B" },
                        ],
                        channels: [
                            {
                                key: "1",
                                name: "a",
                                kind: "voice",
                                source: "voice",
                                category: null,
                                order: "V",
                                private: "yes",
                            },
                        ],
                        skipped: { slowMode: -1, bitrate: 2 },
                    },
                }),
            ),
        ).toEqual({
            v: 1,
            code: "",
            audience: "friends",
            status: "running",
            categories: [{ key: "1", id: CATEGORY, name: "A" }],
            channels: [{ key: "1", name: "a", kind: "voice", category: null, order: "V" }],
            skipped: { slowMode: 0, ageRestricted: 0, userLimit: 0, bitrate: 2, unsupported: 0 },
        });
    });

    it("finds the channels an import already made for the Space", () => {
        const room = (roomId: string, mark?: unknown) =>
            ({
                roomId,
                currentState: {
                    getStateEvents: () => ({ getContent: () => (mark ? { "io.aether.import.discord": mark } : {}) }),
                },
            }) as unknown as Room;
        expect(
            findImportedChannels(
                [
                    room("!a:x", { space: "!space:x", channel: "2" }),
                    room("!b:x", { space: "!other:x", channel: "3" }),
                    room("!c:x"),
                    room("!d:x", { space: "!space:x", channel: 4 }),
                    room("!e:x", { space: "!space:x", channel: "2" }),
                    room("!f:x", "nonsense"),
                ],
                "!space:x",
            ),
        ).toEqual(new Map([["2", "!a:x"]]));
    });
});
