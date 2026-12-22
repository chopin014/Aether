import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { showAtStartup, WindowReveal } from "./window-reveal.js";

describe("WindowReveal", () => {
    const onPageShown = vi.fn();

    beforeEach(() => {
        vi.useFakeTimers();
        onPageShown.mockClear();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("shows the window once storage is ready, the page painted and the app drew its content", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.pagePainted();
        gate.appContentShown();
        expect(reveal).not.toHaveBeenCalled();

        gate.storageIsReady();
        expect(reveal).toHaveBeenCalledTimes(1);
        expect(onPageShown).toHaveBeenCalledTimes(1);
    });

    it("shows a picture of the last screen before the app drew its content", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.storageIsReady();
        gate.pictureReady();
        expect(reveal).not.toHaveBeenCalled();
        gate.pagePainted();
        expect(reveal).toHaveBeenCalledTimes(1);
        // The picture is better to look at than a loading screen, so it stays for longer.
        vi.advanceTimersByTime(2999);
        expect(onPageShown).not.toHaveBeenCalled();

        gate.appContentShown();
        expect(onPageShown).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(5000);
        expect(reveal).toHaveBeenCalledTimes(1);
        expect(onPageShown).toHaveBeenCalledTimes(1);
    });

    it("shows the window at once under the launcher's cover, and the page when it is ready", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.launcherCovers();
        expect(reveal).not.toHaveBeenCalled();
        gate.storageIsReady();
        expect(reveal).toHaveBeenCalledTimes(1);
        // The cover is as good as the picture, so a slow app gets the same time.
        gate.pagePainted();
        vi.advanceTimersByTime(2999);
        expect(onPageShown).not.toHaveBeenCalled();
        gate.appContentShown();
        expect(onPageShown).toHaveBeenCalledTimes(1);

        const silent = new WindowReveal(vi.fn(), onPageShown, 1000, 3000);
        silent.storageIsReady();
        silent.launcherCovers();
        vi.advanceTimersByTime(3000);
        expect(onPageShown).toHaveBeenCalledTimes(2);
    });

    it("takes the picture away when the app says nothing or the page fails", () => {
        for (const giveUp of [
            (): unknown => vi.advanceTimersByTime(3000),
            (gate: WindowReveal): void => gate.showAnyway(),
        ]) {
            onPageShown.mockClear();
            const reveal = vi.fn();
            const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);
            gate.storageIsReady();
            gate.pagePainted();
            gate.pictureReady();
            expect(onPageShown).not.toHaveBeenCalled();
            giveUp(gate);
            expect(onPageShown).toHaveBeenCalledTimes(1);
            expect(reveal).toHaveBeenCalledTimes(1);
        }
    });

    it("does not show the window on the first paint alone", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.storageIsReady();
        gate.pagePainted();
        vi.advanceTimersByTime(999);
        expect(reveal).not.toHaveBeenCalled();

        gate.appContentShown();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("shows the window anyway when the app says nothing after the first paint", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.storageIsReady();
        gate.pagePainted();
        vi.advanceTimersByTime(1000);
        expect(reveal).toHaveBeenCalledTimes(1);

        gate.appContentShown();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("waits for storage even when the page failed", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.showAnyway();
        expect(reveal).not.toHaveBeenCalled();

        gate.storageIsReady();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("waits for storage after the fallback time too", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.pagePainted();
        vi.advanceTimersByTime(5000);
        expect(reveal).not.toHaveBeenCalled();

        gate.storageIsReady();
        expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("never shows the window once cancelled", () => {
        const reveal = vi.fn();
        const gate = new WindowReveal(reveal, onPageShown, 1000, 3000);

        gate.pagePainted();
        gate.cancel();
        gate.storageIsReady();
        gate.appContentShown();
        gate.showAnyway();
        vi.advanceTimersByTime(5000);
        expect(reveal).not.toHaveBeenCalled();
    });
});

describe("showAtStartup", () => {
    function makeWindow(visible: boolean): { isVisible: () => boolean; show: () => void; hide: () => void } {
        const window = {
            visible,
            isVisible: (): boolean => window.visible,
            show: vi.fn(() => (window.visible = true)),
            hide: vi.fn(() => (window.visible = false)),
        };
        return window;
    }

    it("shows the window", () => {
        const window = makeWindow(false);
        showAtStartup(window, false, () => {});
        expect(window.isVisible()).toBe(true);
    });

    it("keeps a window started hidden hidden, even when restoring its state shows it", () => {
        const window = makeWindow(false);
        showAtStartup(window, true, () => window.show());
        expect(window.isVisible()).toBe(false);
    });

    it("keeps showing a window started hidden that someone asked to see while startup waited", () => {
        // Started hidden, then opened again before the app drew its first screen.
        const window = makeWindow(true);
        showAtStartup(window, true, () => {});
        expect(window.isVisible()).toBe(true);
        expect(window.hide).not.toHaveBeenCalled();
    });
});
