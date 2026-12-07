/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { DiscordTemplateFetchResult } from "shared-types";

/** What a Discord template code may look like. Anything else never reaches the network. */
export const DISCORD_TEMPLATE_CODE_PATTERN = /^[A-Za-z0-9-]{2,64}$/;
/** How long Discord has to answer. */
export const DISCORD_TEMPLATE_TIMEOUT_MS = 15_000;
/** Largest answer read. Templates are a few kilobytes; even a 500-channel server's is far below this. */
export const DISCORD_TEMPLATE_MAX_BYTES = 4 * 1024 * 1024;

/** A `fetch` that takes a URL string, which Electron's `net.fetch` and the global `fetch` both are. */
export type DiscordTemplateFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Fetch a Discord server template, which Discord serves without signing in. Only the one public API address is ever
 * requested, without cookies or redirects, and the answer is cut off at {@link DISCORD_TEMPLATE_MAX_BYTES}.
 *
 * @param code - The template's code, as in `discord.new/<code>`.
 * @param fetchImpl - The `fetch` to send it with: Electron's `net.fetch` in the app.
 * @throws when the code is malformed, the request fails or times out, or the answer is too large.
 */
export async function fetchDiscordTemplate(
    code: unknown,
    fetchImpl: DiscordTemplateFetch,
): Promise<DiscordTemplateFetchResult> {
    if (typeof code !== "string" || !DISCORD_TEMPLATE_CODE_PATTERN.test(code)) {
        throw new Error("Not a Discord template code");
    }
    const response = await fetchImpl(`https://discord.com/api/v10/guilds/templates/${code}`, {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(DISCORD_TEMPLATE_TIMEOUT_MS),
    });
    const text = await readCapped(response);
    let body: unknown = null;
    try {
        body = JSON.parse(text);
    } catch {
        // Not JSON, such as an HTML error page from a proxy: the status alone says what happened.
    }
    return { status: response.status, body };
}

/** The response's text, refusing anything over {@link DISCORD_TEMPLATE_MAX_BYTES}, whatever its length header says. */
async function readCapped(response: Response): Promise<string> {
    const declared = Number(response.headers.get("content-length"));
    if (declared > DISCORD_TEMPLATE_MAX_BYTES) {
        await response.body?.cancel();
        throw new Error("Discord template too large");
    }
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > DISCORD_TEMPLATE_MAX_BYTES) {
            await reader.cancel();
            throw new Error("Discord template too large");
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
}
