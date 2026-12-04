/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { readDiscordTemplate, type DiscordTemplate } from "./DiscordTemplate";
import { planDiscordImport, type PlannedChannel } from "./discordImportPlan";
import { compareRanks, isValidRank } from "../../../stores/space-layout/rank";

/** Discord's own "Friends & Family" template, as its API serves it, without its creator. */
const FRIENDS_AND_FAMILY = {
    code: "hgM48av5Q69A",
    name: "Friends & Family",
    description: null,
    serialized_source_guild: {
        name: "Friends & Family",
        description: null,
        region: "us-west",
        verification_level: 0,
        default_message_notifications: 0,
        explicit_content_filter: 0,
        preferred_locale: "en-US",
        afk_channel_id: null,
        afk_timeout: 300,
        system_channel_id: 2,
        system_channel_flags: 0,
        roles: [
            {
                id: 0,
                name: "@everyone",
                permissions: "2248329584434769",
                color: 0,
                colors: null,
                hoist: false,
                mentionable: false,
                icon: null,
                unicode_emoji: null,
            },
        ],
        channels: [
            {
                id: 1,
                type: 4,
                name: "Text Channels",
                position: 1,
                topic: null,
                parent_id: null,
                permission_overwrites: [],
            },
            { id: 2, type: 0, name: "general", position: 1, topic: null, parent_id: 1, permission_overwrites: [] },
            { id: 3, type: 0, name: "games", position: 2, topic: null, parent_id: 1, permission_overwrites: [] },
            { id: 4, type: 0, name: "music", position: 5, topic: null, parent_id: 1, permission_overwrites: [] },
            {
                id: 5,
                type: 4,
                name: "Voice Channels",
                position: 2,
                topic: null,
                parent_id: null,
                permission_overwrites: [],
            },
            { id: 6, type: 2, name: "Lounge", position: 0, parent_id: 5, bitrate: 64000, user_limit: 0 },
            { id: 7, type: 2, name: "Stream Room", position: 1, parent_id: 5, bitrate: 64000, user_limit: 0 },
        ],
    },
};

const EVERYONE = { id: "0", name: "@everyone", permissions: String((1 << 10) | (1 << 11)), raw: {} };

function template(channels: Partial<DiscordTemplate["channels"][0]>[], roles = [EVERYONE]): DiscordTemplate {
    return {
        code: "abc",
        name: "Server",
        roles,
        channels: channels.map((channel, index) => ({
            id: String(index + 1),
            type: 0,
            name: `channel-${index + 1}`,
            position: 0,
            overwrites: [],
            nsfw: false,
            rateLimitPerUser: 0,
            ...channel,
        })),
    };
}

const summary = (channels: PlannedChannel[]): string[] =>
    channels.map((channel) => `${channel.category ?? "-"}/${channel.name}`);

function expectInRankOrder(items: { rank: string }[]): void {
    for (const item of items) expect(isValidRank(item.rank)).toBe(true);
    for (let i = 1; i < items.length; i++) expect(compareRanks(items[i - 1].rank, items[i].rank)).toBe(-1);
}

describe("planDiscordImport", () => {
    it("plans Discord's Friends & Family template", () => {
        const plan = planDiscordImport(readDiscordTemplate(FRIENDS_AND_FAMILY)!);
        expect(plan).toMatchObject({ code: "hgM48av5Q69A", name: "Friends & Family" });
        expect(plan.description).toBeUndefined();
        expect(plan.categories.map((category) => [category.key, category.name])).toEqual([
            ["1", "Text Channels"],
            ["5", "Voice Channels"],
        ]);
        expectInRankOrder(plan.categories);
        expect(plan.channels).toEqual([
            expect.objectContaining({ key: "2", name: "general", kind: "text", source: "text", category: "1" }),
            expect.objectContaining({ key: "3", name: "games", kind: "text", category: "1" }),
            expect.objectContaining({ key: "4", name: "music", kind: "text", category: "1" }),
            expect.objectContaining({ key: "6", name: "Lounge", kind: "voice", source: "voice", category: "5" }),
            expect.objectContaining({ key: "7", name: "Stream Room", kind: "voice", category: "5" }),
        ]);
        for (const channel of plan.channels) {
            expect(channel).toMatchObject({ private: false, readOnly: false });
            expect(channel.topic).toBeUndefined();
        }
        expectInRankOrder(plan.channels.filter((channel) => channel.category === "1"));
        expect(plan.roles).toHaveLength(1);
        expect(plan.skipped).toEqual({ slowMode: 0, ageRestricted: 0, userLimit: 0, bitrate: 0, unsupported: 0 });
    });

    it("maps every channel type Aether can show", () => {
        const plan = planDiscordImport(
            template([
                { type: 0, position: 0 },
                { type: 2, position: 1 },
                { type: 5, position: 2 },
                { type: 13, position: 3 },
                { type: 15, position: 4 },
                { type: 16, position: 5 },
                { type: 11, position: 6 }, // a thread
                { type: 14, position: 7 }, // a directory
                { type: 99, position: 8 },
            ]),
        );
        expect(plan.channels.map((channel) => [channel.source, channel.kind, channel.readOnly])).toEqual([
            ["text", "text", false],
            ["announcement", "text", true],
            ["forum", "text", false],
            ["media", "text", false],
            ["voice", "voice", false],
            ["stage", "voice", false],
        ]);
        expect(plan.skipped.unsupported).toBe(3);
    });

    it("orders channels as Discord shows them: uncategorised first, text before voice, by position then id", () => {
        const plan = planDiscordImport(
            template([
                { id: "10", type: 4, name: "Second", position: 2 },
                { id: "11", type: 4, name: "First", position: 1 },
                { id: "12", type: 4, name: "Tied", position: 2 },
                { id: "20", name: "b-voice", type: 2, position: 0, parentId: "11" },
                { id: "21", name: "b-text", position: 3, parentId: "11" },
                { id: "22", name: "a-text", position: 1, parentId: "11" },
                { id: "23", name: "same-position-later-id", position: 1, parentId: "11" },
                { id: "30", name: "top-voice", type: 2, position: 0 },
                { id: "31", name: "top-text", position: 9 },
                { id: "32", name: "orphan", position: 4, parentId: "999" },
                { id: "40", name: "second", position: 0, parentId: "10" },
            ]),
        );
        expect(plan.categories.map((category) => category.name)).toEqual(["First", "Second", "Tied"]);
        expect(summary(plan.channels)).toEqual([
            "-/orphan",
            "-/top-text",
            "-/top-voice",
            "11/a-text",
            "11/same-position-later-id",
            "11/b-text",
            "11/b-voice",
            "10/second",
        ]);
        expectInRankOrder(plan.channels.filter((channel) => channel.category === null));
        expectInRankOrder(plan.channels.filter((channel) => channel.category === "11"));
    });

    it("gives short, evenly spread keys even to a large server", () => {
        const plan = planDiscordImport(template(Array.from({ length: 500 }, (_, i) => ({ position: i }))));
        expectInRankOrder(plan.channels);
        expect(new Set(plan.channels.map((channel) => channel.rank.length))).toEqual(new Set([2]));
        expect(planDiscordImport(template([{}])).channels[0].rank).toBe("V");
        expect(
            planDiscordImport(template(Array.from({ length: 30 }, () => ({})))).channels.map((c) => c.rank.length),
        ).toEqual(Array(30).fill(1));
    });

    it("compares real Discord snowflake ids as numbers", () => {
        const plan = planDiscordImport(
            template([
                { id: "1000000000000000000", name: "later" },
                { id: "999999999999999999", name: "earlier" },
            ]),
        );
        expect(plan.channels.map((channel) => channel.name)).toEqual(["earlier", "later"]);
    });

    describe("permissions", () => {
        const deny = (bits: number, id = "0") => ({ overwrites: [{ id, type: 0, allow: "0", deny: String(bits) }] });
        const allow = (bits: number) => ({ overwrites: [{ id: "0", type: 0, allow: String(bits), deny: "0" }] });
        const flags = (channels: PlannedChannel[]) => channels.map((c) => [c.name, c.private, c.readOnly]);

        it("makes a channel @everyone cannot see private, and one it cannot send in read only", () => {
            const plan = planDiscordImport(
                template([
                    { name: "hidden", ...deny(1 << 10) },
                    { name: "quiet", ...deny(1 << 11) },
                    { name: "member-only", ...deny(1 << 10, "5") },
                    { name: "member-overwrite", overwrites: [{ id: "0", type: 1, allow: "0", deny: "1024" }] },
                    { name: "open" },
                ]),
            );
            expect(flags(plan.channels)).toEqual([
                ["hidden", true, false],
                ["quiet", false, true],
                ["member-only", false, false],
                ["member-overwrite", false, false],
                ["open", false, false],
            ]);
        });

        it("takes the category's overwrite when the channel has none for @everyone", () => {
            const plan = planDiscordImport(
                template([
                    { id: "1", type: 4, name: "Staff", ...deny((1 << 10) | (1 << 11)) },
                    { id: "2", name: "inherits", parentId: "1" },
                    { id: "3", name: "reopened", parentId: "1", position: 1, ...allow(1 << 10) },
                ]),
            );
            expect(flags(plan.channels)).toEqual([
                ["inherits", true, true],
                ["reopened", false, false],
            ]);
        });

        it("starts from @everyone's own permissions", () => {
            const noSend = { ...EVERYONE, permissions: String(1 << 10) };
            expect(
                flags(
                    planDiscordImport(template([{ name: "a" }, { name: "b", ...allow(1 << 11) }], [noSend])).channels,
                ),
            ).toEqual([
                ["a", false, true],
                ["b", false, false],
            ]);
            const admin = { ...EVERYONE, permissions: "8" };
            expect(flags(planDiscordImport(template([{ name: "a", ...deny(1 << 10) }], [admin])).channels)).toEqual([
                ["a", false, false],
            ]);
        });

        it("finds @everyone by name when the template numbers it differently, and assumes no limits without it", () => {
            const named = { ...EVERYONE, id: "7" };
            expect(
                flags(planDiscordImport(template([{ name: "a", ...deny(1 << 10, "7") }], [named])).channels),
            ).toEqual([["a", true, false]]);
            expect(flags(planDiscordImport(template([{ name: "a", ...deny(1 << 10) }], [])).channels)).toEqual([
                ["a", false, false],
            ]);
        });

        it("keeps announcement channels moderator only even when everyone could send", () => {
            const plan = planDiscordImport(template([{ type: 5, ...allow(1 << 11) }]));
            expect(plan.channels[0].readOnly).toBe(true);
        });
    });

    it("counts the settings it leaves out", () => {
        const plan = planDiscordImport(
            template([
                { rateLimitPerUser: 10, nsfw: true },
                { rateLimitPerUser: 0, nsfw: true },
                { type: 2, bitrate: 96000, userLimit: 5 },
                { type: 13, bitrate: 64000, userLimit: 0 },
                { type: 2 },
            ]),
        );
        expect(plan.skipped).toEqual({ slowMode: 1, ageRestricted: 2, userLimit: 1, bitrate: 1, unsupported: 0 });
    });

    it("cleans names and topics and fills in empty ones", () => {
        const plan = planDiscordImport({
            ...template([
                { type: 4, name: "  \u0000  ", id: "1" },
                { name: "a\u0007b  c", topic: "line one\nline\ttwo  \n", parentId: "1" },
                { name: "", type: 2, parentId: "1", position: 1 },
                { name: "", parentId: "1", position: 2, topic: "   " },
                { name: "x".repeat(150), parentId: "1", position: 3, topic: "y".repeat(5000) },
            ]),
            name: "  My\nserver ",
            description: "About\n\u0001us",
        });
        expect(plan.name).toBe("My server");
        expect(plan.description).toBe("About\n us");
        expect(plan.categories[0].name).toBe("Category");
        expect(plan.channels.map((channel) => channel.name)).toEqual(["a b c", "channel", "x".repeat(100), "Voice"]);
        expect(plan.channels[0].topic).toBe("line one\nline two");
        expect(plan.channels[1].topic).toBeUndefined();
        expect(plan.channels[2].topic).toHaveLength(4096);
    });

    it("plans an empty template", () => {
        expect(planDiscordImport(template([]))).toMatchObject({ categories: [], channels: [] });
    });

    it("keeps empty categories", () => {
        const plan = planDiscordImport(template([{ type: 4, name: "Empty" }]));
        expect(plan.categories.map((category) => category.name)).toEqual(["Empty"]);
        expect(plan.channels).toEqual([]);
    });
});
