/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { readDiscordTemplate } from "./DiscordTemplate";

describe("readDiscordTemplate", () => {
    it("reads the parts of a template an import uses", () => {
        const everyone = { id: 0, name: "@everyone", permissions: "2248329584434769", color: 0, hoist: false };
        expect(
            readDiscordTemplate({
                code: "abc",
                name: "Template name",
                description: "From the template",
                serialized_source_guild: {
                    name: "Friends & Family",
                    description: null,
                    roles: [everyone],
                    channels: [
                        {
                            id: 2,
                            type: 0,
                            name: "general",
                            position: 1,
                            topic: "Say hi",
                            parent_id: 1,
                            permission_overwrites: [{ id: 0, type: 0, allow: "0", deny: "1024" }],
                            nsfw: true,
                            rate_limit_per_user: 5,
                        },
                        { id: 6, type: 2, name: "Lounge", position: 0, bitrate: 96000, user_limit: 4 },
                    ],
                },
            }),
        ).toEqual({
            code: "abc",
            name: "Friends & Family",
            description: "From the template",
            roles: [{ id: "0", name: "@everyone", permissions: "2248329584434769", raw: everyone }],
            channels: [
                {
                    id: "2",
                    type: 0,
                    name: "general",
                    position: 1,
                    topic: "Say hi",
                    parentId: "1",
                    overwrites: [{ id: "0", type: 0, allow: "0", deny: "1024" }],
                    nsfw: true,
                    rateLimitPerUser: 5,
                    bitrate: undefined,
                    userLimit: undefined,
                },
                {
                    id: "6",
                    type: 2,
                    name: "Lounge",
                    position: 0,
                    topic: undefined,
                    parentId: undefined,
                    overwrites: [],
                    nsfw: false,
                    rateLimitPerUser: 0,
                    bitrate: 96000,
                    userLimit: 4,
                },
            ],
        });
    });

    it("falls back to the template's name and copes with missing lists", () => {
        expect(readDiscordTemplate({ code: "abc", name: "Fallback", serialized_source_guild: {} })).toEqual({
            code: "abc",
            name: "Fallback",
            description: undefined,
            channels: [],
            roles: [],
        });
    });

    it("drops channels, roles and overwrites it cannot read", () => {
        const template = readDiscordTemplate({
            serialized_source_guild: {
                roles: [null, { name: "no id" }, { id: "12345678901234567890", permissions: 8 }],
                channels: [
                    "nonsense",
                    { id: -1, type: 0 },
                    { id: 1, type: "0" },
                    {
                        id: "7",
                        type: 0,
                        permission_overwrites: [
                            { id: "x", type: 0 },
                            { id: 3, type: 1 },
                        ],
                    },
                ],
            },
        });
        expect(template?.roles).toEqual([
            {
                id: "12345678901234567890",
                name: "",
                permissions: "8",
                raw: { id: "12345678901234567890", permissions: 8 },
            },
        ]);
        expect(template?.channels.map((channel) => channel.id)).toEqual(["7"]);
        expect(template?.channels[0].overwrites).toEqual([{ id: "3", type: 1, allow: "0", deny: "0" }]);
    });

    it.each([null, "x", [], {}, { code: 10057, message: "Unknown Guild Template" }, { serialized_source_guild: [] }])(
        "refuses %j",
        (body) => {
            expect(readDiscordTemplate(body)).toBeUndefined();
        },
    );
});
