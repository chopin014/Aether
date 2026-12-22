// @vitest-environment happy-dom

import { act, renderHook } from "test-utils-rtl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FirstScreen } from "./FirstScreen";
import * as startupTimings from "./StartupTimings";
import { useFirstScreenPart } from "./useFirstScreenPart";

/** A view model whose snapshot is a count, which each test changes. */
class Counter {
    private listeners = new Set<() => void>();
    public count = 0;

    public getSnapshot = (): number => this.count;

    public subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    public set(count: number): void {
        this.count = count;
        for (const listener of this.listeners) listener();
    }

    public get listening(): number {
        return this.listeners.size;
    }
}

const isDrawn = (count: number): boolean => count > 0;

describe("useFirstScreenPart", () => {
    let firstScreen: FirstScreen;
    let partDrawn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
        firstScreen = new FirstScreen(() => {});
        vi.spyOn(FirstScreen, "instance", "get").mockReturnValue(firstScreen);
        partDrawn = vi.spyOn(firstScreen, "partDrawn");
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("notes the part in the frame after the view model first shows it, and stops listening", () => {
        const vm = new Counter();
        renderHook(() => useFirstScreenPart("chats", vm, isDrawn));
        vi.advanceTimersToNextFrame();
        expect(partDrawn).not.toHaveBeenCalled();

        act(() => vm.set(1));
        expect(partDrawn).not.toHaveBeenCalled();
        expect(vm.listening).toBe(0);
        vi.advanceTimersToNextFrame();
        expect(partDrawn).toHaveBeenCalledExactlyOnceWith("chats");

        vm.set(2);
        vi.advanceTimersToNextFrame();
        expect(partDrawn).toHaveBeenCalledTimes(1);
    });

    it("notes a part shown from the start, and marks the startup step with it", () => {
        const mark = vi.spyOn(startupTimings, "markStartup");
        const vm = new Counter();
        vm.count = 1;
        renderHook(() => useFirstScreenPart("room", vm, isDrawn, "room_shown"));
        vi.advanceTimersToNextFrame();
        expect(partDrawn).toHaveBeenCalledExactlyOnceWith("room");
        expect(mark).toHaveBeenCalledWith("room_shown");
    });

    it("waits until the page shows a part that is drawn later than its data", () => {
        const vm = new Counter();
        vm.count = 1;
        let inPage = false;
        const isInPage = (): boolean => inPage;
        renderHook(() => useFirstScreenPart("chats", vm, isDrawn, undefined, isInPage));
        vi.advanceTimersToNextFrame();
        vi.advanceTimersToNextFrame();
        expect(partDrawn).not.toHaveBeenCalled();

        inPage = true;
        vi.advanceTimersToNextFrame();
        expect(partDrawn).toHaveBeenCalledExactlyOnceWith("chats");
    });

    it("stops waiting for the page once the first screen was shown without the part", () => {
        const vm = new Counter();
        vm.count = 1;
        const isInPage = vi.fn(() => false);
        renderHook(() => useFirstScreenPart("chats", vm, isDrawn, undefined, isInPage));
        vi.advanceTimersToNextFrame();
        firstScreen.screenShown();
        vi.advanceTimersToNextFrame();
        vi.advanceTimersToNextFrame();
        expect(isInPage).toHaveBeenCalledTimes(1);
        expect(partDrawn).not.toHaveBeenCalled();
    });

    it("does nothing once the first screen was shown", () => {
        firstScreen.screenShown();
        const vm = new Counter();
        vm.count = 1;
        renderHook(() => useFirstScreenPart("chats", vm, isDrawn));
        vi.advanceTimersToNextFrame();
        expect(partDrawn).not.toHaveBeenCalled();
        expect(vm.listening).toBe(0);
    });

    it("notes nothing from a view that goes before its frame is drawn", () => {
        const vm = new Counter();
        vm.count = 1;
        const { unmount } = renderHook(() => useFirstScreenPart("chats", vm, isDrawn));
        unmount();
        vi.advanceTimersToNextFrame();
        expect(partDrawn).not.toHaveBeenCalled();
    });
});
