import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeKeepAwake } from "./direct-share.js";

const { start, stop } = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock("electron", () => ({
    app: {},
    dialog: {},
    ipcMain: {},
    shell: {},
    powerSaveBlocker: { start, stop },
}));

describe("makeKeepAwake", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        start.mockReset().mockReturnValueOnce(0).mockReturnValueOnce(1);
        stop.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("keeps the computer awake once for as long as it is asked again, then lets it sleep", () => {
        const keepAwake = makeKeepAwake();
        keepAwake();
        vi.advanceTimersByTime(40_000);
        keepAwake();
        vi.advanceTimersByTime(40_000);
        expect(start).toHaveBeenCalledExactlyOnceWith("prevent-app-suspension");
        expect(stop).not.toHaveBeenCalled();

        vi.advanceTimersByTime(20_000);
        expect(stop).toHaveBeenCalledExactlyOnceWith(0);

        keepAwake();
        expect(start).toHaveBeenCalledTimes(2);
    });
});
