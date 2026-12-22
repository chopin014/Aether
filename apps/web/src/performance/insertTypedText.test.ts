// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import { TimelineRenderingType } from "../contexts/RoomContext";
import { Action } from "../dispatcher/actions";
import defaultDispatcher from "../dispatcher/dispatcher";
import { insertTypedText } from "./insertTypedText";

describe("insertTypedText", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("focuses the message box and puts the text in it", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockReturnValue();
        insertTypedText("olá");
        expect(dispatch.mock.calls.map(([payload]) => payload)).toEqual([
            { action: Action.FocusSendMessageComposer },
            { action: Action.ComposerInsert, text: "olá", timelineRenderingType: TimelineRenderingType.Room },
        ]);
    });

    it.each([undefined, ""])("does nothing when nothing was typed (%j)", (text) => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockReturnValue();
        insertTypedText(text);
        expect(dispatch).not.toHaveBeenCalled();
    });
});
