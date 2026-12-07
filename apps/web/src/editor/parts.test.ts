/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, vi, afterEach } from "vitest";

import { CustomEmojiPart, EmojiPart, PlainPart, Type } from "./parts";
import { createPartCreator } from "./__mocks__";
import SettingsStore from "../settings/SettingsStore";

describe("editor/parts", () => {
    describe("appendUntilRejected", () => {
        const femaleFacepalmEmoji = "🤦‍♀️";

        it("should not accept emoji strings into type=plain", () => {
            const part = new PlainPart();
            expect(part.appendUntilRejected(femaleFacepalmEmoji, "")).toEqual(femaleFacepalmEmoji);
            expect(part.text).toEqual("");
        });

        it("should accept emoji strings into type=emoji", () => {
            const part = new EmojiPart();
            expect(part.appendUntilRejected(femaleFacepalmEmoji, "")).toBeUndefined();
            expect(part.text).toEqual(femaleFacepalmEmoji);
        });
    });

    it("should not explode on room pills for unknown rooms", () => {
        const pc = createPartCreator();
        const part = pc.roomPill("#room:server");
        expect(() => part.toDOMNode()).not.toThrow();
    });
});

describe("createMentionParts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("never follows a mention with a colon in the desktop shell", () => {
        vi.spyOn(SettingsStore, "getValue").mockImplementation(
            (name): any => name === "feature_desktop_shell" || name === "MessageComposerInput.insertTrailingColon",
        );

        const [, postfix] = createPartCreator().createMentionParts(true, "Alice", "@alice:e.com");

        expect(postfix.text).toBe(" ");
    });

    describe("CustomEmojiPart", () => {
        it("keeps its shortcode as text and draws its image over it", () => {
            const part = new CustomEmojiPart("mxc://hs/gg", "gg", "https://hs/media/gg");
            expect(part.text).toBe(":gg:");
            expect(part.shortcode).toBe("gg");
            const node = part.toDOMNode() as HTMLElement;
            expect(node.className).toBe("mx_CustomEmojiPill");
            expect(node.getAttribute("contentEditable")).toBe("false");
            expect(node.textContent).toBe(":gg:");
            expect(node.getAttribute("aria-label")).toBe(":gg:");
            expect(node.style.getPropertyValue("--avatar-background")).toBe("url('https://hs/media/gg')");
        });

        it("survives being saved and restored with the composer's draft", () => {
            const pc = createPartCreator();
            const restored = pc.deserializePart(pc.customEmoji("gg", "mxc://hs/gg").serialize());
            expect(restored?.serialize()).toEqual({ type: "custom-emoji", text: ":gg:", resourceId: "mxc://hs/gg" });
            // A draft entry with no image falls back to its text.
            expect(pc.deserializePart({ type: Type.CustomEmoji, text: ":gg:" })?.serialize()).toEqual({
                type: "plain",
                text: ":gg:",
            });
        });
    });
});
