// @vitest-environment jsdom
/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { cropRect } from "@element-hq/web-shared-components";
import { unmockIntlDateTimeFormat } from "test-utils/date";

import {
    BANNER_FIELD,
    BIO_FIELD_COMMET,
    BIO_FIELD_MSC4440,
    BIO_FIELD_SABLE,
    buildProfileWrites,
    EMPTY_RICH_PROFILE,
    MAX_BIO_LENGTH,
    MAX_BOARD_ITEMS,
    MAX_FAVOURITE_GAMES,
    MAX_LINKS,
    NAME_COLOUR_FIELD,
    parseProfileUrl,
    parseRichProfile,
    PRONOUNS_FIELD_STABLE,
    PRONOUNS_FIELD_UNSTABLE,
    RICH_PROFILE_FIELD,
    richFieldBytes,
    serialiseRichField,
    STATUS_FIELD,
    type RichProfile,
} from "./richProfile";

describe("parseRichProfile", () => {
    it("reads a complete Aether profile", () => {
        const profile = parseRichProfile({
            [BANNER_FIELD]: "mxc://example.org/banner",
            [RICH_PROFILE_FIELD]: {
                v: 1,
                banner_animated: true,
                theme: { primary: "#101018", accent: "#2a0a40" },
                decoration: "flame-crown",
                effect: "snow",
                nameplate: { preset: "moonlit" },
                name: { font: "pixel", effect: "neon", colour: "#ff0000", colour_end: "#00ff00" },
                links: [{ label: "Site", url: "https://example.org" }],
                board: { title: "Games", items: [{ title: "Squad", caption: "brrr", mxc: "mxc://example.org/a" }] },
                tag: "!space:example.org",
            },
        });
        expect(profile).toMatchObject({
            bannerMxc: "mxc://example.org/banner",
            bannerAnimated: true,
            theme: { primary: "#101018", accent: "#2a0a40" },
            decoration: "flame-crown",
            effect: "snow",
            nameplate: { preset: "moonlit" },
            nameFont: "pixel",
            nameEffect: "neon",
            nameColour: "#ff0000",
            nameColourEnd: "#00ff00",
            links: [{ label: "Site", url: "https://example.org/" }],
            boardTitle: "Games",
            board: [{ title: "Squad", caption: "brrr", mxc: "mxc://example.org/a" }],
            tagSpaceId: "!space:example.org",
        });
    });

    it("ignores everything malformed rather than passing it to the views", () => {
        const profile = parseRichProfile({
            [BANNER_FIELD]: "https://tracker.example/pixel.gif",
            [RICH_PROFILE_FIELD]: {
                theme: { primary: "red;background:url(https://tracker.example)", accent: "#2a0a40" },
                decoration: "../../evil",
                effect: { toString: "x" },
                nameplate: { mxc: "https://tracker.example/plate.png" },
                name: { font: "Comic Sans", effect: "expression(alert(1))", colour: "url(x)" },
                links: [
                    { label: "bad", url: "javascript:alert(1)" },
                    { label: "bad", url: "data:text/html,<script>alert(1)</script>" },
                    { label: "bad", url: "https://user:pass@example.org/" },
                    "not an object",
                ],
                board: { items: [{ mxc: "http://tracker.example/a.png" }, 7] },
                tag: "not a room id",
            },
        });
        expect(profile).toMatchObject({ links: [], board: [] });
        for (const key of [
            "bannerMxc",
            "theme",
            "decoration",
            "effect",
            "nameplate",
            "nameFont",
            "nameEffect",
            "nameColour",
            "tagSpaceId",
        ] as const) {
            expect(profile[key]).toBeUndefined();
        }
    });

    it.each([null, 5, "text", [], true])("survives an Aether field of %j", (value) => {
        expect(parseRichProfile({ [RICH_PROFILE_FIELD]: value })).toMatchObject({ links: [], board: [] });
    });

    it("caps lengths and counts", () => {
        const profile = parseRichProfile({
            [BIO_FIELD_MSC4440]: { "m.text": [{ body: "x".repeat(MAX_BIO_LENGTH * 2) }] },
            [RICH_PROFILE_FIELD]: {
                links: Array.from({ length: 50 }, (_, i) => ({ label: "a", url: `https://example.org/${i}` })),
                board: { items: Array.from({ length: 50 }, () => ({ title: "x", mxc: "mxc://example.org/a" })) },
            },
        });
        expect(profile.bio).toHaveLength(MAX_BIO_LENGTH);
        expect(profile.links).toHaveLength(MAX_LINKS);
        expect(profile.board).toHaveLength(MAX_BOARD_ITEMS);
    });

    it("removes bidirectional controls that could disguise a label", () => {
        const profile = parseRichProfile({
            [RICH_PROFILE_FIELD]: { links: [{ label: "safe‮txt.exe", url: "https://example.org" }] },
        });
        expect(profile.links[0].label).toBe("safetxt.exe");
    });

    describe("fields from other clients", () => {
        it("reads a banner and a bio written by Commet", () => {
            const profile = parseRichProfile({
                [BANNER_FIELD]: "mxc://example.org/b",
                [BIO_FIELD_COMMET]: { format: "org.matrix.custom.html", formatted_body: "Hello<br/><b>world</b>" },
            });
            expect(profile.bannerMxc).toBe("mxc://example.org/b");
            expect(profile.bio).toBe("Hello\nworld");
        });

        it("prefers the plain text of MSC4440 and reduces HTML to text", () => {
            expect(
                parseRichProfile({
                    [BIO_FIELD_MSC4440]: {
                        "m.text": [
                            { body: "<i>rich</i>", mimetype: "text/html" },
                            { body: "plain", mimetype: "text/plain" },
                        ],
                    },
                }).bio,
            ).toBe("plain");
            expect(
                parseRichProfile({
                    [BIO_FIELD_MSC4440]: { "m.text": [{ body: "<i>rich</i>", mimetype: "text/html" }] },
                }).bio,
            ).toBe("rich");
        });

        it("strips markup from a Sable bio without ever keeping it", () => {
            const bio = parseRichProfile({
                [BIO_FIELD_SABLE]: '<img src=x onerror="alert(1)">Hi<script>evil()</script>',
            }).bio;
            expect(bio).not.toContain("<");
            expect(bio).toContain("Hi");
        });

        it("reads pronouns from the stable field first, then the unstable one", () => {
            expect(parseRichProfile({ [PRONOUNS_FIELD_UNSTABLE]: [{ summary: "they/them" }] }).pronouns).toBe(
                "they/them",
            );
            expect(
                parseRichProfile({
                    [PRONOUNS_FIELD_STABLE]: [{ summary: "she/her" }],
                    [PRONOUNS_FIELD_UNSTABLE]: [{ summary: "they/them" }],
                }).pronouns,
            ).toBe("she/her");
        });

        it("uses a Sable name colour when Aether has none", () => {
            expect(parseRichProfile({ [NAME_COLOUR_FIELD]: "#123456" }).nameColour).toBe("#123456");
            expect(parseRichProfile({ [NAME_COLOUR_FIELD]: "pink" }).nameColour).toBeUndefined();
        });
    });

    it("reads a status and a usable timezone", () => {
        // The test setup replaces this with a version that pins every timezone to UTC.
        unmockIntlDateTimeFormat();
        const profile = parseRichProfile({
            [STATUS_FIELD]: { emoji: "🎧🎧", text: " Listening " },
            "m.tz": "America/Sao_Paulo",
        });
        expect(profile.status).toEqual({ emoji: "🎧", text: "Listening" });
        expect(profile.timezone).toBe("America/Sao_Paulo");
        expect(parseRichProfile({ "m.tz": "Mars/Olympus" }).timezone).toBeUndefined();
    });
});

describe("parseProfileUrl", () => {
    it("shows an internationalised lookalike host in its real form", () => {
        expect(parseProfileUrl("https://аррӏе.com/")?.host).toMatch(/^xn--/);
    });

    it("rejects anything but plain http(s)", () => {
        for (const value of [
            "ftp://x.org",
            "javascript:alert(1)",
            "not a url",
            "",
            1,
            "https://a:b@x.org",
            `https://x.org/${"a".repeat(600)}`,
        ]) {
            expect(parseProfileUrl(value)).toBeUndefined();
        }
    });
});

describe("serialiseRichField", () => {
    const decorated: RichProfile = {
        ...EMPTY_RICH_PROFILE,
        decoration: "halo",
        nameFont: "pixel",
        nameEffect: "neon",
        links: [{ label: "Site", url: "https://example.org/" }],
    };

    it("stores nothing for an empty profile", () => {
        expect(serialiseRichField(EMPTY_RICH_PROFILE)).toBeUndefined();
    });

    it("round-trips through parsing", () => {
        const parsed = parseRichProfile({ [RICH_PROFILE_FIELD]: serialiseRichField(decorated) });
        expect(parsed).toMatchObject({
            decoration: "halo",
            nameFont: "pixel",
            nameEffect: "neon",
            links: decorated.links,
        });
    });

    it("keeps an animated banner's framing and an animated nameplate through a save", () => {
        const profile: RichProfile = {
            ...EMPTY_RICH_PROFILE,
            bannerMxc: "mxc://example.org/banner",
            bannerAnimated: true,
            bannerFrame: { x: 0, y: 0.123456, width: 1, height: 0.5 },
            nameplate: { mxc: "mxc://example.org/plate", animated: true },
        };
        const field = serialiseRichField(profile);
        expect(field).toMatchObject({
            banner_frame: { x: 0, y: 0.1235, width: 1, height: 0.5 },
            nameplate: { mxc: "mxc://example.org/plate", animated: true },
        });
        expect(
            parseRichProfile({ [BANNER_FIELD]: "mxc://example.org/banner", [RICH_PROFILE_FIELD]: field }),
        ).toMatchObject({
            bannerFrame: { x: 0, y: 0.1235, width: 1, height: 0.5 },
            nameplate: { mxc: "mxc://example.org/plate", animated: true },
        });
    });

    it("keeps the smallest frame the editor can make, through a save and a read", () => {
        // A square image framed 3:1 at the editor's 5x zoom keeps a fifteenth of its height.
        const frame = cropRect({ imageWidth: 600, imageHeight: 600, rotation: 0, aspectRatio: 3, zoom: 5 }, 0.5, 0.5);
        expect(frame.height).toBeCloseTo(1 / 15);
        const profile: RichProfile = { ...EMPTY_RICH_PROFILE, bannerMxc: "mxc://example.org/b", bannerFrame: frame };
        const stored = { [BANNER_FIELD]: "mxc://example.org/b", [RICH_PROFILE_FIELD]: serialiseRichField(profile) };
        const read = parseRichProfile(stored).bannerFrame!;
        expect(read.width).toBeCloseTo(frame.width, 3);
        expect(read.height).toBeCloseTo(frame.height, 3);
    });

    it("drops a banner frame that is malformed, outside the image or empty, or has no banner", () => {
        const read = (frame: unknown, banner: string | null = "mxc://example.org/banner"): unknown =>
            parseRichProfile({ [BANNER_FIELD]: banner ?? undefined, [RICH_PROFILE_FIELD]: { banner_frame: frame } })
                .bannerFrame;
        expect(read({ x: 0.1, y: 0.1, width: 0.5, height: 0.3 })).toEqual({ x: 0.1, y: 0.1, width: 0.5, height: 0.3 });
        expect(read({ x: "0", y: 0, width: 1, height: 1 })).toBeUndefined();
        expect(read({ x: 0.6, y: 0, width: 0.6, height: 1 })).toBeUndefined();
        expect(read({ x: 0, y: 0, width: 0, height: 0.5 })).toBeUndefined();
        expect(read({ x: 0, y: 0, width: Infinity, height: 1 })).toBeUndefined();
        expect(read({ x: 0, y: 0, width: 1, height: 1 }, null)).toBeUndefined();
    });

    it("keeps fields a newer client wrote and it does not understand", () => {
        const field = serialiseRichField(decorated, { future_thing: { a: 1 }, decoration: "orbit" });
        expect(field).toMatchObject({ future_thing: { a: 1 }, decoration: "halo" });
    });

    it("does not store the defaults", () => {
        const field = serialiseRichField({
            ...EMPTY_RICH_PROFILE,
            nameFont: "default",
            nameEffect: "none",
            decoration: "halo",
        });
        expect(field).toEqual({ v: 1, decoration: "halo" });
    });

    it("measures the stored size", () => {
        expect(richFieldBytes(EMPTY_RICH_PROFILE)).toBe(2);
        expect(richFieldBytes(decorated)).toBeGreaterThan(10);
    });
});

describe("buildProfileWrites", () => {
    it("writes nothing when nothing changed", () => {
        const raw = { [RICH_PROFILE_FIELD]: { v: 1, decoration: "halo" } };
        const current = parseRichProfile(raw);
        expect(buildProfileWrites(raw, current, current, "en")).toEqual([]);
    });

    it("writes nothing when the server returned the same field with its keys reordered", () => {
        const raw = { [RICH_PROFILE_FIELD]: { decoration: "halo", name: { font: "pixel", effect: "neon" }, v: 1 } };
        const current = parseRichProfile(raw);
        expect(buildProfileWrites(raw, current, current, "en")).toEqual([]);
    });

    it("writes a bio to every field other clients read, with its markup escaped", () => {
        const writes = buildProfileWrites({}, EMPTY_RICH_PROFILE, { ...EMPTY_RICH_PROFILE, bio: "a<b>\nc" }, "en");
        expect(writes).toEqual([
            { key: BIO_FIELD_MSC4440, value: { "m.text": [{ body: "a<b>\nc", mimetype: "text/plain" }] } },
            { key: BIO_FIELD_COMMET, value: { format: "org.matrix.custom.html", formatted_body: "a&lt;b&gt;<br/>c" } },
            { key: BIO_FIELD_SABLE, value: "a&lt;b&gt;<br/>c" },
        ]);
    });

    it("deletes what was cleared", () => {
        const raw = {
            [BANNER_FIELD]: "mxc://example.org/b",
            [PRONOUNS_FIELD_UNSTABLE]: [{ summary: "they/them" }],
            [RICH_PROFILE_FIELD]: { v: 1, decoration: "halo" },
        };
        const writes = buildProfileWrites(raw, parseRichProfile(raw), EMPTY_RICH_PROFILE, "en");
        expect(writes).toEqual(
            expect.arrayContaining([
                { key: RICH_PROFILE_FIELD, value: null },
                { key: BANNER_FIELD, value: null },
                { key: PRONOUNS_FIELD_UNSTABLE, value: null },
            ]),
        );
    });

    it("records pronouns with the editing language", () => {
        expect(
            buildProfileWrites({}, EMPTY_RICH_PROFILE, { ...EMPTY_RICH_PROFILE, pronouns: "ela/dela" }, "pt-BR"),
        ).toContainEqual({
            key: PRONOUNS_FIELD_UNSTABLE,
            value: [{ language: "pt-BR", summary: "ela/dela" }],
        });
    });
});

describe("favourite games", () => {
    it("keeps up to twelve named games with safe ids and MXC icons only", () => {
        const games = Array.from({ length: 15 }, (_, i) => ({ name: `Game ${i}`, id: `Q${i}` }));
        const parsed = parseRichProfile({
            [RICH_PROFILE_FIELD]: {
                games: [
                    { name: "Hades", id: "Q1", mxc: "mxc://example.org/abc" },
                    { name: "Bad icon", mxc: "https://example.org/x.png", id: "<script>" },
                    { id: "Q2" },
                    ...games,
                ],
            },
        });
        expect(parsed.games?.slice(0, 2)).toEqual([
            { name: "Hades", id: "Q1", mxc: "mxc://example.org/abc" },
            { name: "Bad icon" },
        ]);
        expect(parsed.games).toHaveLength(MAX_FAVOURITE_GAMES);
        expect(parseRichProfile({}).games).toBeUndefined();
    });

    it("saves the games and drops the key when there are none", () => {
        const field = serialiseRichField({ ...EMPTY_RICH_PROFILE, games: [{ name: "Factorio", id: "Q16972008" }] });
        expect(field).toEqual({ v: 1, games: [{ name: "Factorio", id: "Q16972008" }] });
        expect(serialiseRichField({ ...EMPTY_RICH_PROFILE, games: [] }, { games: [{ name: "Old" }] })).toBeUndefined();
    });

    it("reads the favourite game with its comment and known tags, keeping one skill level", () => {
        const parsed = parseRichProfile({
            [RICH_PROFILE_FIELD]: {
                favourite_game: {
                    name: "Heroes III",
                    cover: "mxc://example.org/cover",
                    comment: "x".repeat(300),
                    tags: ["obsessed", "expert", "made_up", "casual", "obsessed", "open_to_play"],
                },
                rotation: [{ name: "Factorio", tags: "expert" }, { comment: "no name" }, { name: "Hades" }],
                want_to_play: [{ name: "Silksong", cover: "https://example.org/c.jpg" }],
            },
        });
        expect(parsed.favouriteGame).toEqual({
            name: "Heroes III",
            cover: "mxc://example.org/cover",
            comment: "x".repeat(200),
            tags: ["casual", "obsessed", "open_to_play"],
        });
        expect(parsed.rotation).toEqual([{ name: "Factorio" }, { name: "Hades" }]);
        // Covers must be on Matrix media, never an outside link that would reveal who looks at the profile.
        expect(parsed.wantToPlay).toEqual([{ name: "Silksong" }]);
    });

    it("saves every game list under its own key and keeps keys from newer clients", () => {
        const field = serialiseRichField(
            {
                ...EMPTY_RICH_PROFILE,
                favouriteGame: { name: "Hades", cover: "mxc://example.org/c", tags: ["love_it"], comment: undefined },
                rotation: [{ name: "Factorio", comment: "Main bus" }],
                wantToPlay: [{ name: "Silksong", id: "Q1" }],
            },
            { future: 1, rotation: [{ name: "Old" }] },
        );
        expect(field).toEqual({
            v: 1,
            future: 1,
            favourite_game: { name: "Hades", cover: "mxc://example.org/c", tags: ["love_it"] },
            rotation: [{ name: "Factorio", comment: "Main bus" }],
            want_to_play: [{ name: "Silksong", id: "Q1" }],
        });
    });
});
