export default function factory(options?: WorkerOptions): Worker {
    return new Worker(
        /* webpackChunkName: "steady-timer.worker" */ new URL("./steadyTimer.worker.ts", import.meta.url),
        options,
    );
}
