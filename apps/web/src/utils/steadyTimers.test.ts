import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type SteadyTimerRequest } from "./steadyTimers";

/** The timer worker, with its messages delivered when the test says so. */
class FakeWorker {
    public static last: FakeWorker;
    public onmessage: ((event: { data: number }) => void) | null = null;
    public onerror?: (event: { message: string }) => void;
    public readonly requests: SteadyTimerRequest[] = [];
    public readonly terminate = vi.fn();

    public constructor() {
        FakeWorker.last = this;
    }

    public postMessage(request: SteadyTimerRequest): void {
        this.requests.push(request);
    }
}

vi.mock("../workers/steadyTimerWorkerFactory", () => ({ default: () => new FakeWorker() }));

describe("steady timers", () => {
    let timers: typeof import("./steadyTimers");

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.stubGlobal("Worker", FakeWorker);
        vi.resetModules();
        timers = await import("./steadyTimers");
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("rings when the worker says so, not when the page's own timers do", () => {
        const callback = vi.fn();
        const id = timers.setSteadyTimeout(callback, 100);
        vi.advanceTimersByTime(1_000);
        expect(callback).not.toHaveBeenCalled();
        expect(FakeWorker.last.requests).toEqual([{ id, delay: 100 }]);

        FakeWorker.last.onmessage!({ data: id });
        FakeWorker.last.onmessage!({ data: id });
        expect(callback).toHaveBeenCalledTimes(1);
    });

    it("does not ring once cleared, even if the worker already did", () => {
        const callback = vi.fn();
        const id = timers.setSteadyTimeout(callback, 100);
        timers.clearSteadyTimer(id);
        timers.clearSteadyTimer(undefined);
        expect(FakeWorker.last.requests.at(-1)).toEqual({ id, delay: null });
        FakeWorker.last.onmessage!({ data: id });
        expect(callback).not.toHaveBeenCalled();
    });

    it("repeats an interval until its callback stops it", () => {
        let count = 0;
        const id = timers.setSteadyInterval(() => {
            if (++count === 2) timers.clearSteadyTimer(id);
        }, 50);
        for (let i = 0; i < 5; i++) FakeWorker.last.onmessage!({ data: id });
        expect(count).toBe(2);
    });

    it("lets the page keep time when the worker fails", () => {
        const callback = vi.fn();
        timers.setSteadyTimeout(callback, 100);
        const cleared = timers.setSteadyTimeout(callback, 100);
        FakeWorker.last.onerror!({ message: "blocked" });
        timers.clearSteadyTimer(cleared);
        timers.setSteadyTimeout(callback, 200);
        vi.advanceTimersByTime(100);
        expect(callback).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(100);
        expect(callback).toHaveBeenCalledTimes(2);
        expect(FakeWorker.last.terminate).toHaveBeenCalled();
    });

    it("rings an interval once at a time when the worker fails with a ring on its way", () => {
        const callback = vi.fn();
        const id = timers.setSteadyInterval(callback, 100);
        FakeWorker.last.onerror!({ message: "blocked" });
        FakeWorker.last.onmessage?.({ data: id });
        vi.advanceTimersByTime(100);
        expect(callback).toHaveBeenCalledTimes(1);
        timers.clearSteadyTimer(id);
        vi.advanceTimersByTime(1_000);
        expect(callback).toHaveBeenCalledTimes(1);
    });
});
