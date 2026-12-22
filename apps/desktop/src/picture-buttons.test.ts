import { beforeEach, describe, expect, it, vi } from "vitest";

import { PictureButtons } from "./picture-buttons.js";

describe("PictureButtons", () => {
    const actions = { minimize: vi.fn(), maximize: vi.fn(), close: vi.fn() };
    const uncover = vi.fn();
    let buttons: PictureButtons;

    beforeEach(() => {
        vi.clearAllMocks();
        buttons = new PictureButtons(actions, uncover);
    });

    it.each([
        ["minimize", "window"],
        ["close", "tray"],
    ] as const)("takes the picture away at once on %s, and keeps the window hidden until then", (button, stage) => {
        buttons.press(button);
        expect(uncover).toHaveBeenCalledTimes(1);
        expect(buttons.keepHidden).toBe(true);
        expect(actions[button]).not.toHaveBeenCalled();
        buttons.reach(stage);
        buttons.reach("page");
        expect(actions[button]).toHaveBeenCalledTimes(1);
    });

    it("keeps the picture until the page is there before the window changes its size", () => {
        buttons.press("maximize");
        buttons.reach("window");
        buttons.reach("tray");
        expect(buttons.keepHidden).toBe(false);
        expect(uncover).not.toHaveBeenCalled();
        expect(actions.maximize).not.toHaveBeenCalled();
        buttons.reach("page");
        expect(actions.maximize).toHaveBeenCalledTimes(1);
    });

    it("acts at once when startup is far enough, and only on the last button", () => {
        buttons.press("maximize");
        buttons.press("minimize");
        buttons.reach("window");
        buttons.reach("page");
        expect(actions.minimize).toHaveBeenCalledTimes(1);
        expect(actions.maximize).not.toHaveBeenCalled();
        buttons.press("maximize");
        expect(actions.maximize).toHaveBeenCalledTimes(1);
    });
});
