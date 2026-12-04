/*
Copyright 2024 New Vector Ltd.
Copyright 2022 Ryan Browne <code@commonlawfeature.com>

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, describe, it, expect, vi } from "vitest";
import { stubClient, mkStubRoom } from "test-utils";

import EmojiProvider from "./EmojiProvider";
import { add } from "../emojipicker/recent";
import { MatrixClientPeg } from "../MatrixClientPeg";
import { ImagePackStore } from "../stores/image-packs/ImagePackStore";
import { type ImagePack, type PackImage } from "../stores/image-packs/imagePackEvents";

const EMOJI_SHORTCODES = [
    ":+1",
    ":heart",
    ":grinning",
    ":hand",
    ":man",
    ":sweat",
    ":monkey",
    ":boat",
    ":mailbox",
    ":cop",
    ":bow",
    ":kiss",
    ":golf",
];

// Some emoji shortcodes are too short and do not actually trigger autocompletion until the ending `:`.
// This means that we cannot compare their autocompletion before and after the ending `:` and have
// to simply assert that the final completion with the colon is the exact emoji.
const TOO_SHORT_EMOJI_SHORTCODE = [{ emojiShortcode: ":o", expectedEmoji: "⭕️" }];

interface CompletionComponentProps {
    title: string;
}

describe("EmojiProvider", function () {
    const testRoom = mkStubRoom(undefined, undefined, undefined);
    stubClient();
    MatrixClientPeg.safeGet();

    it.each(EMOJI_SHORTCODES)("Returns consistent results after final colon %s", async function (emojiShortcode) {
        const ep = new EmojiProvider(testRoom);
        const range = { beginning: true, start: 0, end: 3 };
        const completionsBeforeColon = await ep.getCompletions(emojiShortcode, range);
        const completionsAfterColon = await ep.getCompletions(emojiShortcode + ":", range);

        const firstCompletionWithoutColon = completionsBeforeColon[0].completion;
        const firstCompletionWithColon = completionsAfterColon[0].completion;

        expect(firstCompletionWithoutColon).toEqual(firstCompletionWithColon);
    });

    it.each(TOO_SHORT_EMOJI_SHORTCODE)(
        "Returns correct results after final colon $emojiShortcode",
        async ({ emojiShortcode, expectedEmoji }) => {
            const ep = new EmojiProvider(testRoom);
            const range = { beginning: true, start: 0, end: 3 };
            const completions = await ep.getCompletions(emojiShortcode + ":", range);

            expect(completions[0].completion).toEqual(expectedEmoji);
        },
    );

    it("Recently used emojis are correctly sorted", async function () {
        add("😘"); //kissing_heart
        add("💗"); //heartpulse
        add("💗"); //heartpulse
        add("😍"); //heart_eyes

        const ep = new EmojiProvider(testRoom);
        const completionsList = await ep.getCompletions(":heart", { beginning: true, start: 0, end: 6 });
        expect((completionsList[0]?.component?.props as CompletionComponentProps).title).toEqual(":heartpulse:");
        expect((completionsList[1]?.component?.props as CompletionComponentProps).title).toEqual(":heart_eyes:");
    });

    it("Exact match in recently used takes the lead", async function () {
        add("😘"); //kissing_heart
        add("💗"); //heartpulse
        add("💗"); //heartpulse
        add("😍"); //heart_eyes

        add("❤️"); //heart
        const ep = new EmojiProvider(testRoom);
        const completionsList = await ep.getCompletions(":heart", { beginning: true, start: 0, end: 6 });

        expect((completionsList[0]?.component?.props as CompletionComponentProps).title).toEqual(":heart:");
        expect((completionsList[1]?.component?.props as CompletionComponentProps).title).toEqual(":heartpulse:");
        expect((completionsList[2]?.component?.props as CompletionComponentProps).title).toEqual(":heart_eyes:");
    });

    describe("custom emoji", () => {
        const image = (shortcode: string, url = `mxc://hs/${shortcode}`): PackImage => ({
            shortcode,
            url,
            usage: new Set(["emoticon"]),
        });
        const serverPack: ImagePack = { id: "!s|", roomId: "!s", displayName: "Cats", images: [] };
        const userPack: ImagePack = { id: "user", images: [] };

        afterEach(() => vi.restoreAllMocks());

        it("come first, exact before prefix before substring, carrying the image", async () => {
            vi.spyOn(ImagePackStore.instance, "getImages").mockReturnValue([
                { image: image("big_heart"), pack: serverPack },
                { image: image("heartbeat_cat"), pack: serverPack },
                { image: image("heart", "mxc://hs/mine"), pack: userPack },
                { image: image("unrelated"), pack: serverPack },
            ]);
            const ep = new EmojiProvider(testRoom);
            const completions = await ep.getCompletions(":heart", { beginning: true, start: 0, end: 6 });

            expect(completions.slice(0, 3).map((c) => [c.type, c.completion, c.completionId])).toEqual([
                ["custom-emoji", ":heart:", "mxc://hs/mine"],
                ["custom-emoji", ":heartbeat_cat:", "mxc://hs/heartbeat_cat"],
                ["custom-emoji", ":big_heart:", "mxc://hs/big_heart"],
            ]);
            // The pack is named so two emoji with one shortcode can be told apart.
            expect((completions[0].component.props as { description: string }).description).toBe("Your emoji");
            expect((completions[1].component.props as { description: string }).description).toBe("Cats");
            // Unicode emoji follow.
            expect(completions[3].type).toBeUndefined();
        });

        it("are not suggested for ASCII emoticons", async () => {
            const getImages = vi.spyOn(ImagePackStore.instance, "getImages").mockReturnValue([]);
            const ep = new EmojiProvider(testRoom);
            await ep.getCompletions(";-)", { beginning: true, start: 0, end: 3 });
            expect(getImages).not.toHaveBeenCalled();
        });
    });
});
