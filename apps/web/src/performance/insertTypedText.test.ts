// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import { TimelineRenderingType } from "../contexts/RoomContext";
import { Action } from "../dispatcher/actions";
import defaultDispatcher from "../dispatcher/dispatcher";
import { ComposerType } from "../dispatcher/payloads/ComposerInsertPayload";
import { composerKeyBuffer } from "./ComposerKeyBuffer";
import { insertTypedText } from "./insertTypedText";

describe("insertTypedText", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("focuses the message box and puts the text in it", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockReturnValue();
        insertTypedText("olá");
        expect(dispatch.mock.calls).toEqual([
            [{ action: Action.FocusSendMessageComposer }, true],
            [
                {
                    action: Action.ComposerInsert,
                    text: "olá",
                    atEnd: true,
                    timelineRenderingType: TimelineRenderingType.Room,
                    composerType: ComposerType.Send,
                },
                true,
            ],
        ]);
    });

    it("leaves the text for a message box that is still to be drawn", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockReturnValue();
        composerKeyBuffer.expect("!room:server");
        insertTypedText("olá");
        expect(composerKeyBuffer.take("!room:server")).toBe("olá");
        expect(dispatch).not.toHaveBeenCalled();
        composerKeyBuffer.reset();
    });

    it("keeps the text for the room it was typed for, also while another is being opened", () => {
        const dispatch = vi.spyOn(defaultDispatcher, "dispatch").mockReturnValue();
        composerKeyBuffer.expect("!other:server");
        insertTypedText("olá", "!room:server");
        expect(composerKeyBuffer.take("!other:server")).toBe("");
        expect(composerKeyBuffer.take("!room:server")).toBe("olá");
        expect(dispatch).not.toHaveBeenCalled();
        composerKeyBuffer.reset();
    });
});
