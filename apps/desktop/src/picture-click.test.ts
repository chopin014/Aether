import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PictureClick } from "./picture-click.js";

describe("PictureClick", () => {
    const click = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers();
        click.mockClear();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it("clicks where the picture was last clicked once the app is there", () => {
        const pictureClick = new PictureClick();
        pictureClick.clicked(1, 2);
        pictureClick.clicked(30, 40);
        pictureClick.appReady(click);
        expect(click).toHaveBeenCalledExactlyOnceWith(30, 40);

        // The picture is still up for a moment after that.
        pictureClick.clicked(5, 6);
        expect(click).toHaveBeenLastCalledWith(5, 6);
        pictureClick.appReady(click);
        expect(click).toHaveBeenCalledTimes(2);
    });

    it("leaves out a click from long ago", () => {
        const pictureClick = new PictureClick();
        pictureClick.clicked(1, 2);
        vi.advanceTimersByTime(5001);
        pictureClick.appReady(click);
        expect(click).not.toHaveBeenCalled();
    });
});
