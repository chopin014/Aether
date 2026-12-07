/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type DiscoverCategory } from "@element-hq/web-shared-components";

import SdkConfig from "../../SdkConfig";

/** A hand-picked community shown at the top of Discover. */
export interface FeaturedCommunity {
    /** Public address, which keeps working if the room is upgraded. */
    alias: string;
    /** Topic tab it also appears under. Communities without one only appear on Home. */
    category?: Exclude<DiscoverCategory, "home">;
    /** ISO 639-1 code of the language spoken there. */
    language: string;
}

/**
 * Aether's featured communities: active, moderated, public, and safe to show to anyone. Chosen for a spread of
 * topics and languages, and checked on 2026-12-04 to resolve as public rooms. A deployment can replace the list with
 * `discover.featured` in its config.
 */
export const FEATURED_COMMUNITIES: FeaturedCommunity[] = [
    // Spaces
    { alias: "#videogames:zirco.dev", category: "gaming", language: "en" },
    { alias: "#community:matrix.org", category: "tech", language: "en" },
    { alias: "#rock-metal-music:matrix.org", category: "music", language: "en" },
    { alias: "#stickers-and-emojis:fairydust.space", category: "entertainment", language: "en" },
    { alias: "#prismlauncher:matrix.org", category: "gaming", language: "en" },
    { alias: "#space:xonotic.org", category: "gaming", language: "en" },
    { alias: "#space:opensuse.org", category: "tech", language: "en" },
    { alias: "#CalyxOS:matrix.org", category: "tech", language: "en" },
    { alias: "#rselfhosted:selfhosted.chat", category: "tech", language: "en" },
    { alias: "#gaming-linux-fr:matrix.org", category: "gaming", language: "fr" },
    { alias: "#morpheus_community_matrix:matrix.org", category: "education", language: "de" },
    { alias: "#music.ua:matrix.org", category: "music", language: "uk" },
    { alias: "#decouverte:club1.fr", language: "fr" },
    { alias: "#ceskejmatrix:matrix.org", language: "cs" },
    // Rooms
    { alias: "#rfe-languages:matrix.org", category: "education", language: "en" },
    { alias: "#anime:matrix.org", category: "entertainment", language: "en" },
    { alias: "#vgpc:zirco.dev", category: "gaming", language: "en" },
    { alias: "#tabletoproleplayinggeneral-sltc:sabrinateenlich.win", category: "gaming", language: "en" },
    { alias: "#musicbrainz:chatbrainz.org", category: "music", language: "en" },
    { alias: "#formula1:matrix.org", category: "entertainment", language: "en" },
    { alias: "#foodies:devture.com", category: "entertainment", language: "en" },
    { alias: "#booktalk:pixie.town", category: "entertainment", language: "en" },
    { alias: "#birding:matrix.org", category: "entertainment", language: "en" },
    { alias: "#kde:kde.org", category: "tech", language: "en" },
    { alias: "#homelabbing:codestorm.net", category: "tech", language: "en" },
    { alias: "#raspberrypi:matrix.org", category: "tech", language: "en" },
    { alias: "#obsidian:matrix.org", category: "education", language: "en" },
    { alias: "#cprogramming:matrix.org", category: "education", language: "en" },
    { alias: "#rust_lang:matrix.org", category: "education", language: "en" },
    { alias: "#dsa:matrix.org", category: "education", language: "en" },
    { alias: "#LinguisticAcademy:matrix.org", category: "education", language: "zh" },
    { alias: "#pt-br:opensuse.org", category: "tech", language: "pt" },
    { alias: "#pt:nixos.org", category: "tech", language: "pt" },
    { alias: "#es:opensuse.org", category: "tech", language: "es" },
    { alias: "#de:opensuse.org", category: "tech", language: "de" },
    { alias: "#angrytux:aria-net.org", category: "tech", language: "de" },
];

const CATEGORIES = new Set(["gaming", "music", "entertainment", "tech", "education"]);

/** The featured list from config when it has one, otherwise Aether's own. Malformed entries are dropped. */
export function featuredCommunities(): FeaturedCommunity[] {
    const configured: unknown = SdkConfig.getObject("discover")?.get("featured");
    if (!Array.isArray(configured)) return FEATURED_COMMUNITIES;
    return configured.flatMap((entry): FeaturedCommunity[] => {
        if (typeof entry?.alias !== "string" || !entry.alias.startsWith("#")) return [];
        return [
            {
                alias: entry.alias,
                category: CATEGORIES.has(entry.category) ? entry.category : undefined,
                language: typeof entry.language === "string" ? entry.language : "",
            },
        ];
    });
}
