import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WindowReveal } from "./window-reveal.js";

describe("WindowReveal", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("shows the window once storage is ready, the page painted and the app drew its content", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, 1000);

        gate.pagePainted();
        gate.appContentShown();
        expect(reveal).not.toHaveBeenCalled();

        gate.storageIsReady();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("does not show the window on the first paint alone", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, 1000);

        gate.storageIsReady();
        gate.pagePainted();
        vi.advanceTimersByTime(999);
        expect(reveal).not.toHaveBeenCalled();

        gate.appContentShown();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("shows the window anyway when the app says nothing after the first paint", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, 1000);

        gate.storageIsReady();
        gate.pagePainted();
        vi.advanceTimersByTime(1000);
        expect(reveal).toHaveBeenCalledTimes(1);

        gate.appContentShown();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("waits for storage even when the page failed", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, 1000);

        gate.showAnyway();
        expect(reveal).not.toHaveBeenCalled();

        gate.storageIsReady();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("waits for storage after the fallback time too", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, 1000);

        gate.pagePainted();
        vi.advanceTimersByTime(5000);
        expect(reveal).not.toHaveBeenCalled();

        gate.storageIsReady();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("never shows the window once cancelled", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, 1000);

        gate.pagePainted();
        gate.cancel();
        gate.storageIsReady();
        gate.appContentShown();
        gate.showAnyway();
        vi.advanceTimersByTime(5000);
        expect(reveal).not.toHaveBeenCalled();
    });
});
