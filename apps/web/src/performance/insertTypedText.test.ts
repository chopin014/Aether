// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TimelineRenderingType } from "../contexts/RoomContext";
import { Action } from "../dispatcher/actions";
import defaultDispatcher from "../dispatcher/dispatcher";
import { ComposerType } from "../dispatcher/payloads/ComposerInsertPayload";
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import { type ActionPayload } from "../dispatcher/payloads";
import { MatrixClientPeg } from "../MatrixClientPeg";
import { MetaSpace } from "../stores/spaces";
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

    describe("typed after a click on a server", () => {
        const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
        const view = (payload: ActionPayload): void => defaultDispatcher.dispatch(payload);

        beforeEach(() => {
            vi.spyOn(MatrixClientPeg, "get").mockReturnValue({
                getRoom: (id: string) => ({ isSpaceRoom: () => id === "!server:server" }),
            } as unknown as MatrixClient);
        });
        afterEach(() => composerKeyBuffer.reset());

        it.each(["!server:server", MetaSpace.Home])("goes to the room that %s opens", async (id) => {
            // As the click has done by now
            view({ action: Action.ViewRoom, room_id: "!first:server" });
            insertTypedText("olá", id, true);
            await nextTask();
            expect(composerKeyBuffer.take("!first:server")).toBe("olá");
        });

        it("goes there too when more of it comes later", async () => {
            view({ action: Action.ViewRoom, room_id: "!first:server" });
            insertTypedText("", "!server:server", true);
            await nextTask();
            insertTypedText("olá", "!server:server", false);
            expect(composerKeyBuffer.take("!first:server")).toBe("olá");
            insertTypedText("olá", MetaSpace.Home, false);
            expect(composerKeyBuffer.take("!first:server")).toBe("");
        });

        it("goes nowhere when the server opened no room, or was not opened", async () => {
            insertTypedText("olá", "!server:server", true);
            await nextTask();
            view({ action: Action.ViewHomePage });
            insertTypedText("olá", MetaSpace.Home, true);
            view({ action: Action.ViewRoom, room_id: "!first:server" });
            await nextTask();
            insertTypedText("olá", "!server:server", false);
            view({ action: Action.ViewRoom, room_id: "!first:server" });
            await nextTask();
            expect(composerKeyBuffer.take("!first:server")).toBe("");
        });
    });
});
