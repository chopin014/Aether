/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "test-utils-rtl";
import { EventType, MatrixEvent, RelationType, Room } from "matrix-js-sdk/src/matrix";
import { stubClient } from "test-utils";

import ReactionPicker from "./ReactionPicker";
import { EmojiPickerWithRecents } from "../../../emojipicker/EmojiPickerWithRecents";

vi.mock("../../../emojipicker/EmojiPickerWithRecents", () => ({ EmojiPickerWithRecents: vi.fn(() => null) }));

describe("ReactionPicker", () => {
    const setUp = (): { client: ReturnType<typeof stubClient>; room: Room; event: MatrixEvent } => {
        const client = stubClient();
        const room = new Room("!r:hs", client, client.getSafeUserId());
        vi.spyOn(client, "getRoom").mockReturnValue(room);
        const event = new MatrixEvent({ type: "m.room.message", room_id: "!r:hs", event_id: "$msg", content: {} });
        render(<ReactionPicker mxEvent={event} onFinished={vi.fn()} />);
        return { client, room, event };
    };
    const pickerProps = (): React.ComponentProps<typeof EmojiPickerWithRecents> =>
        vi.mocked(EmojiPickerWithRecents).mock.lastCall![0];

    it("offers the room's custom emoji", () => {
        const { room } = setUp();
        expect(pickerProps().room).toBe(room);
    });

    it("reacts with a custom emoji's address and sends its name along", () => {
        const { client } = setUp();
        pickerProps().onChoose("mxc://hs/gg", { key: "mxc://hs/gg", shortcode: "gg", imageUrl: "https://hs/gg" });
        expect(client.sendEvent).toHaveBeenCalledWith("!r:hs", EventType.Reaction, {
            "m.relates_to": { rel_type: RelationType.Annotation, event_id: "$msg", key: "mxc://hs/gg" },
            "shortcode": "gg",
            "com.beeper.reaction.shortcode": "gg",
        });
    });

    it("reacts with a Unicode emoji as before", () => {
        const { client } = setUp();
        pickerProps().onChoose("🎉");
        expect(client.sendEvent).toHaveBeenCalledWith("!r:hs", EventType.Reaction, {
            "m.relates_to": { rel_type: RelationType.Annotation, event_id: "$msg", key: "🎉" },
        });
    });
});
