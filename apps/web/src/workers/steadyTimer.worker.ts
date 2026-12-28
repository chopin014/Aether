import { type SteadyTimerRequest } from "../utils/steadyTimers";

const ctx = self as unknown as Worker;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

ctx.addEventListener("message", ({ data: { id, delay } }: MessageEvent<SteadyTimerRequest>): void => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (delay === null) return;
    timers.set(
        id,
        setTimeout(() => {
            timers.delete(id);
            ctx.postMessage(id);
        }, delay),
    );
});
