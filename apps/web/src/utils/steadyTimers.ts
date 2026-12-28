import { logger } from "matrix-js-sdk/src/logger";

import steadyTimerWorkerFactory from "../workers/steadyTimerWorkerFactory";

/** What the timer worker is asked: ring for `id` after `delay` milliseconds, or not at all when null. */
export interface SteadyTimerRequest {
    id: number;
    delay: number | null;
}

/** A timer from {@link setSteadyTimeout} or {@link setSteadyInterval}. */
export type SteadyTimer = number;

interface Pending {
    callback: () => void;
    /** When it is due, in case the worker fails and the page has to time it after all. */
    due: number;
    /** The page's own timer, when there is no worker. */
    fallback?: ReturnType<typeof setTimeout>;
}

const pending = new Map<SteadyTimer, Pending>();
let nextId = 1;
/** Null once a worker could not be used, so the page times everything itself. */
let worker: Worker | null | undefined;

function ring(id: SteadyTimer): void {
    const timer = pending.get(id);
    pending.delete(id);
    timer?.callback();
}

function timeInPage(id: SteadyTimer, timer: Pending): void {
    timer.fallback = setTimeout(() => ring(id), Math.max(0, timer.due - Date.now()));
}

function getWorker(): Worker | null {
    if (worker !== undefined) return worker;
    if (typeof Worker === "undefined") return (worker = null);
    try {
        const thread = steadyTimerWorkerFactory();
        thread.onmessage = ({ data }: MessageEvent<SteadyTimer>): void => ring(data);
        thread.onerror = (event): void => {
            logger.warn("The timer worker failed, so timers slow down while the window is hidden", event.message);
            // What it already sent must not ring as well: the page times everything from here on.
            thread.onmessage = null;
            thread.terminate();
            worker = null;
            for (const [id, timer] of pending) timeInPage(id, timer);
        };
        worker = thread;
    } catch (error) {
        logger.warn("No timer worker, so timers slow down while the window is hidden", error);
        worker = null;
    }
    return worker;
}

/**
 * Like setTimeout, but on time while the window is hidden. The browser runs a hidden page's own timers once a second,
 * or once a minute after a while; a worker's timers are left alone. For work that has to go on in the background,
 * not for anything on screen.
 */
export function setSteadyTimeout(callback: () => void, delay: number): SteadyTimer {
    const id = nextId++;
    const timer: Pending = { callback, due: Date.now() + delay };
    pending.set(id, timer);
    const thread = getWorker();
    if (thread) thread.postMessage({ id, delay } satisfies SteadyTimerRequest);
    else timeInPage(id, timer);
    return id;
}

/** Like setInterval, but on time while the window is hidden: see {@link setSteadyTimeout}. */
export function setSteadyInterval(callback: () => void, delay: number): SteadyTimer {
    const id = nextId++;
    const again = (): void => {
        const timer: Pending = {
            // Set up before the callback runs, so that the callback can stop the interval.
            callback: () => {
                again();
                callback();
            },
            due: Date.now() + delay,
        };
        pending.set(id, timer);
        const thread = getWorker();
        if (thread) thread.postMessage({ id, delay } satisfies SteadyTimerRequest);
        else timeInPage(id, timer);
    };
    again();
    return id;
}

/** Stops a timer from {@link setSteadyTimeout} or {@link setSteadyInterval}. */
export function clearSteadyTimer(id: SteadyTimer | undefined): void {
    if (id === undefined) return;
    const timer = pending.get(id);
    if (!timer) return;
    pending.delete(id);
    if (timer.fallback !== undefined) clearTimeout(timer.fallback);
    else worker?.postMessage({ id, delay: null } satisfies SteadyTimerRequest);
}
