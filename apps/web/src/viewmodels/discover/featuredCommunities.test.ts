/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it } from "vitest";

import { FEATURED_COMMUNITIES, featuredCommunities } from "./featuredCommunities";
import SdkConfig from "../../SdkConfig";

afterEach(() => SdkConfig.reset());

describe("featuredCommunities", () => {
    it("uses Aether's list by default, with unique public addresses", () => {
        expect(featuredCommunities()).toBe(FEATURED_COMMUNITIES);
        const aliases = FEATURED_COMMUNITIES.map(({ alias }) => alias);
        expect(new Set(aliases).size).toBe(aliases.length);
        for (const { alias, language } of FEATURED_COMMUNITIES) {
            expect(alias).toMatch(/^#[^:]+:[^:]+$/);
            expect(language).toMatch(/^[a-z]{2}$/);
        }
    });

    it("lets config replace the list, dropping malformed entries and unknown tabs", () => {
        SdkConfig.put({
            discover: {
                featured: [
                    { alias: "#ours:example.org", category: "music", language: "fr" },
                    { alias: "#odd:example.org", category: "cooking" as "music" },
                    { alias: "!room-id:example.org" },
                    { alias: 4 as unknown as string },
                ],
            },
        });
        expect(featuredCommunities()).toEqual([
            { alias: "#ours:example.org", category: "music", language: "fr" },
            { alias: "#odd:example.org", category: undefined, language: "" },
        ]);
    });

    it("lets config turn featured communities off", () => {
        SdkConfig.put({ discover: { featured: [] } });
        expect(featuredCommunities()).toEqual([]);
    });
});
