import { describe, expect, it } from "vitest";
import { MatrixEvent } from "matrix-js-sdk/src/matrix";

import shouldHideEvent from "./shouldHideEvent";
import { SOUNDBOARD_EVENT, SOUNDBOARD_PLAY } from "./audio/soundboard/Soundboard";

describe("soundboard timeline visibility", () => {
    it.each([SOUNDBOARD_EVENT, SOUNDBOARD_PLAY])("hides %s from chat", (type) => {
        expect(shouldHideEvent(new MatrixEvent({ type, content: {} }))).toBe(true);
    });
});
