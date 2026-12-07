/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { DISCORD_TEMPLATE_MAX_BYTES, type DiscordTemplateFetch, fetchDiscordTemplate } from "./discord-template.js";

function respond(body: BodyInit | null, init: ResponseInit = {}): DiscordTemplateFetch {
    return vi.fn<DiscordTemplateFetch>().mockResolvedValue(new Response(body, init));
}

describe("fetchDiscordTemplate", () => {
    it("asks Discord's public template API for the code, without cookies or redirects", async () => {
        const fetchImpl = respond(JSON.stringify({ code: "hgM48av5Q69A", name: "Friends" }), { status: 200 });

        await expect(fetchDiscordTemplate("hgM48av5Q69A", fetchImpl)).resolves.toEqual({
            status: 200,
            body: { code: "hgM48av5Q69A", name: "Friends" },
        });
        expect(fetchImpl).toHaveBeenCalledWith(
            "https://discord.com/api/v10/guilds/templates/hgM48av5Q69A",
            expect.objectContaining({ method: "GET", credentials: "omit", redirect: "error" }),
        );
        expect(vi.mocked(fetchImpl).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    });

    it.each([undefined, 42, "a", "../../users/@me", "abc?x=1", "abc/def", "x".repeat(65)])(
        "refuses %s without sending anything",
        async (code) => {
            const fetchImpl = respond("{}");
            await expect(fetchDiscordTemplate(code, fetchImpl)).rejects.toThrow("Not a Discord template code");
            expect(fetchImpl).not.toHaveBeenCalled();
        },
    );

    it("passes on Discord's status and error body", async () => {
        const fetchImpl = respond(JSON.stringify({ message: "Unknown Guild Template", code: 10057 }), { status: 404 });
        await expect(fetchDiscordTemplate("nope", fetchImpl)).resolves.toEqual({
            status: 404,
            body: { message: "Unknown Guild Template", code: 10057 },
        });
    });

    it("gives a null body for an answer that is not JSON", async () => {
        await expect(fetchDiscordTemplate("abc", respond("<html>", { status: 502 }))).resolves.toEqual({
            status: 502,
            body: null,
        });
        await expect(fetchDiscordTemplate("abc", respond(null, { status: 204 }))).resolves.toEqual({
            status: 204,
            body: null,
        });
    });

    it("refuses an answer that says it is too large", async () => {
        const fetchImpl = respond("{}", { headers: { "Content-Length": String(DISCORD_TEMPLATE_MAX_BYTES + 1) } });
        await expect(fetchDiscordTemplate("abc", fetchImpl)).rejects.toThrow("too large");
    });

    it("stops reading an answer that grows too large", async () => {
        const chunk = new Uint8Array(1024 * 1024);
        let sent = 0;
        const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
                sent++;
                controller.enqueue(chunk);
            },
        });
        await expect(fetchDiscordTemplate("abc", respond(stream))).rejects.toThrow("too large");
        expect(sent).toBeLessThanOrEqual(6);
    });
});
