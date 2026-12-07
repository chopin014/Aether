/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { parseDiscordTemplateCode } from "./discordTemplateLink";

describe("parseDiscordTemplateCode", () => {
    it.each([
        ["hgM48av5Q69A", "hgM48av5Q69A"],
        ["  hgM48av5Q69A \n", "hgM48av5Q69A"],
        ["https://discord.new/hgM48av5Q69A", "hgM48av5Q69A"],
        ["discord.new/hgM48av5Q69A", "hgM48av5Q69A"],
        ["http://discord.new/hgM48av5Q69A/", "hgM48av5Q69A"],
        ["https://www.discord.new/hgM48av5Q69A", "hgM48av5Q69A"],
        ["https://discord.com/template/hgM48av5Q69A", "hgM48av5Q69A"],
        ["https://discord.com/template/hgM48av5Q69A?utm=x#y", "hgM48av5Q69A"],
        ["discord.com/template/hgM48av5Q69A", "hgM48av5Q69A"],
        ["https://canary.discord.com/template/abc-DEF", "abc-DEF"],
        ["https://discordapp.com/template/hgM48av5Q69A", "hgM48av5Q69A"],
        ["https://discord.com/api/v10/guilds/templates/hgM48av5Q69A", "hgM48av5Q69A"],
        ["https://discord.com/api/guilds/templates/hgM48av5Q69A", "hgM48av5Q69A"],
        ["HTTPS://DISCORD.COM/template/hgM48av5Q69A", "hgM48av5Q69A"],
    ])("reads %j as %j", (input, code) => {
        expect(parseDiscordTemplateCode(input)).toBe(code);
    });

    it.each([
        "",
        "x",
        "has spaces",
        "https://discord.gg/abcdef",
        "https://discord.com/invite/abcdef",
        "https://discord.com/channels/1/2",
        "https://discord.com/template/",
        "https://discord.com/template/a/b",
        "https://discord.new/",
        "https://discord.new/a/b",
        "https://discord.new.evil.example/abc",
        "https://evil.example/template/abc",
        "https://user:pass@discord.com/template/abc",
        "https://discord.com:8443/template/abc",
        "ftp://discord.new/abc",
        "javascript:alert(1)",
        "https://discord.new/" + "x".repeat(65),
        "https://discord.new/abc%2F..",
        "#aether:matrix.org",
    ])("refuses %j", (input) => {
        expect(parseDiscordTemplateCode(input)).toBeUndefined();
    });
});
