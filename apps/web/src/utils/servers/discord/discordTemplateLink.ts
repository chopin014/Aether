/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** What a Discord template code may look like. The desktop app checks the same before sending anything. */
const CODE_PATTERN = /^[A-Za-z0-9-]{2,64}$/;

/** Discord's own web addresses, where a template's page sits at `/template/<code>`. */
const DISCORD_HOSTS = new Set([
    "discord.com",
    "www.discord.com",
    "ptb.discord.com",
    "canary.discord.com",
    "discordapp.com",
    "www.discordapp.com",
]);

/** Template paths on Discord's own hosts: its page, and its API address with or without a version. */
const DISCORD_PATHS = [/^\/template\/([^/]+)\/?$/, /^\/api(?:\/v\d+)?\/guilds\/templates\/([^/]+)\/?$/];

/**
 * The code of a Discord server template from what someone pasted: a `discord.new/<code>` link, a
 * `discord.com/template/<code>` page, the template's API address, or the bare code.
 *
 * @returns the code, or undefined when the text is none of those.
 */
export function parseDiscordTemplateCode(input: string): string | undefined {
    const text = input.trim();
    if (CODE_PATTERN.test(text)) return text;

    let url: URL;
    try {
        // People often paste the address without its scheme.
        url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
        return undefined;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (url.username || url.password || url.port) return undefined;

    const host = url.hostname.toLowerCase();
    let code: string | undefined;
    if (host === "discord.new" || host === "www.discord.new") {
        code = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    } else if (DISCORD_HOSTS.has(host)) {
        for (const pattern of DISCORD_PATHS) {
            code = pattern.exec(url.pathname)?.[1] ?? code;
        }
    }
    return code !== undefined && CODE_PATTERN.test(code) ? code : undefined;
}
