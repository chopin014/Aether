/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { isAdultCommunity, isBlockedCommunity } from "./discoverSafety";

describe("isBlockedCommunity", () => {
    it.each([
        [{ name: "Loli Audios" }],
        [{ name: "Friends", topic: "share your l0l1 pics" }],
        [{ name: "Chat", canonical_alias: "#shotacon:example.org" }],
        [{ name: "萝莉群" }],
        [{ name: "Night", topic: "jailbait and more" }],
        [{ name: "Club", topic: "ロリコン歓迎" }],
    ])("blocks %j", (row) => {
        expect(isBlockedCommunity(row)).toBe(true);
    });

    it.each([
        [{ name: "Lolipop Café" }],
        [{ name: "Halal chat", topic: "rules:\n1# no porn or gore\n5# no promotion of pedophilia or zoophilia" }],
        [{ name: "Hangout", topic: "1/ No child porn nor porn in general" }],
        [{ name: "Shotokan karate" }],
        [{ name: "Spanish chat", topic: "¡Qué pedo!" }],
    ])("keeps %j", (row) => {
        expect(isBlockedCommunity(row)).toBe(false);
    });
});

describe("isAdultCommunity", () => {
    it.each([
        [{ name: "NSFW - Hentai" }],
        [{ name: "Pawdventurer's Guild", topic: "(18+) place for chatter and art" }],
        [{ name: "Asians <3", topic: "A room to post sfw and nsfw content" }],
        [{ name: "Late night", topic: "s3x chat" }],
        [{ name: "Chat", canonical_alias: "#nsfw-memes:example.org" }],
        [{ name: "Grupo", topic: "putaria liberada" }],
        [{ name: "Room 🔞" }],
        [{ name: "Канал", topic: "порно" }],
    ])("marks %j as adult", (row) => {
        expect(isAdultCommunity(row)).toBe(true);
    });

    it.each([
        [{ name: "Qubes OS", topic: "Rules:\n- no spam\n- try and avoid sending nsfw or similar" }],
        [{ name: "Architect Plaza", topic: "Be kind. 6. NSFW content is not to be posted" }],
        [{ name: "Heaven vs Hell", topic: "Do any kind of Rp. rules: 1 no nsfw or porn or hentai" }],
        [{ name: "Linux", topic: "Ведите себя культурно. 18+ контент под запретом" }],
        [{ name: "Starlight Café", topic: "In this space, we don't allow: AI scrapers, NSFW/18+" }],
        [{ name: "Pixiv Collection SFW", topic: "Bookmarks that are not marked R-18" }],
        [{ name: "群", topic: "欢迎！禁止色情内容" }],
        [{ name: "Gaming", topic: "No porn, gore or hentai" }],
        [{ name: "Rock & Metal" }],
    ])("keeps %j family friendly", (row) => {
        expect(isAdultCommunity(row)).toBe(false);
    });
});
