/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { loadDiscordTemplate } from "./loadDiscordTemplate";

const answering = (status: number, body: unknown) => ({
    fetchDiscordTemplate: vi.fn().mockResolvedValue({ status, body }),
});

describe("loadDiscordTemplate", () => {
    it("loads a template", async () => {
        const platform = answering(200, { code: "abc", serialized_source_guild: { name: "Club" } });
        await expect(loadDiscordTemplate("abc", platform)).resolves.toEqual({
            template: expect.objectContaining({ code: "abc", name: "Club" }),
        });
        expect(platform.fetchDiscordTemplate).toHaveBeenCalledWith("abc");
    });

    it.each([
        [404, { message: "Unknown Guild Template", code: 10057 }, "not_found"],
        [400, { code: 10057 }, "not_found"],
        [429, { retry_after: 1 }, "rate_limited"],
        [500, null, "failed"],
        [200, { message: "not a template" }, "failed"],
    ])("reports %i %j as %s", async (status, body, failure) => {
        await expect(loadDiscordTemplate("abc", answering(status, body))).resolves.toEqual({ failure });
    });

    it("reports a failed request", async () => {
        const platform = { fetchDiscordTemplate: vi.fn().mockRejectedValue(new Error("timeout")) };
        await expect(loadDiscordTemplate("abc", platform)).resolves.toEqual({ failure: "failed" });
        await expect(loadDiscordTemplate("abc", null)).resolves.toEqual({ failure: "failed" });
    });
});
