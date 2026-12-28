// The benchmark's arithmetic, checked on its own: no page or homeserver is needed.
import { expect, test } from "@playwright/test";

import {
    add,
    blockingWithin,
    compareRuns,
    longestOverlapping,
    overlapping,
    percentile,
    pooledSamples,
    type Samples,
    summarise,
    withoutProbes,
} from "./metrics";

test.describe("benchmark metrics", () => {
    test("takes percentiles by nearest rank", () => {
        const samples = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
        expect(percentile(samples, 50)).toBe(5);
        expect(percentile(samples, 95)).toBe(10);
        expect(percentile(samples, 100)).toBe(10);
        expect(percentile([42], 95)).toBe(42);
        expect(percentile([], 50)).toBeUndefined();
    });

    test("summarises only metrics with samples, rounding what is added", () => {
        const samples: Samples = {};
        add(samples, "switch", 10.4);
        add(samples, "switch", 20.6);
        add(samples, "switch", undefined);
        add(samples, "switch", Number.NaN);
        add(samples, "never", undefined);

        expect(samples).toEqual({ switch: [10, 21] });
        expect(summarise({ ...samples, empty: [] })).toEqual({ switch: { n: 2, p50: 10, p95: 21, max: 21 } });
    });

    test("counts a task that runs into the window, but not one that ends as it starts", () => {
        const tasks = [
            { start: 0, duration: 100 }, // runs into the window
            { start: 100, duration: 60 }, // ends exactly as the window starts
            { start: 200, duration: 70 }, // inside
            { start: 400, duration: 80 }, // starts as the window ends
        ];

        expect(overlapping(tasks, 160, 400)).toEqual([tasks[2]]);
        expect(overlapping(tasks, 50, 400)).toEqual([tasks[0], tasks[1], tasks[2]]);
        expect(longestOverlapping(tasks, 50, 400)).toBe(100);
        expect(longestOverlapping(tasks, 500, 600)).toBe(0);
    });

    test("counts only the blocking inside the window", () => {
        // 120 ms long, blocking from 50 ms in. The window cuts it at 100 ms, so 50 ms of it blocks inside.
        expect(blockingWithin([{ start: 0, duration: 120 }], 0, 100)).toBe(50);
        // Started before the window: only its blocking from the window's start counts.
        expect(blockingWithin([{ start: 0, duration: 120 }], 80, 200)).toBe(40);
        // Shorter than 50 ms: no blocking.
        expect(blockingWithin([{ start: 0, duration: 40 }], 0, 100)).toBe(0);
    });

    test("takes the benchmark's own work out of the tasks it ran in", () => {
        const tasks = [
            { start: 0, duration: 100 },
            { start: 200, duration: 60 },
            { start: 400, duration: 80 },
        ];
        const probes = [
            // Inside the first task.
            { start: 10, duration: 5 },
            // Running past the end of the first task: only its part inside counts.
            { start: 95, duration: 20 },
            // Enough of the second that it would not have been a long task.
            { start: 210, duration: 15 },
            // Between tasks.
            { start: 300, duration: 30 },
        ];
        expect(withoutProbes(tasks, probes)).toEqual([
            { start: 0, duration: 90 },
            { start: 400, duration: 80 },
        ]);
        expect(withoutProbes(tasks, [])).toEqual(tasks);
    });

    test("compares two runs metric by metric, relative to their mean", () => {
        const steady = Array.from({ length: 20 }, (_, i) => 100 + i);
        const rows = compareRuns(
            { steady, noisy: [10, 10, 10, 10], idle: [0, 0], onlyFirst: [1] },
            { steady: steady.map((value) => value + 2), noisy: [10, 10, 10, 20], idle: [0, 0] },
        );
        expect(rows.map((row) => row.metric)).toEqual(["steady", "noisy", "idle"]);
        const [steadyRow, noisyRow, idleRow] = rows;
        expect(steadyRow.p50).toEqual([109, 111]);
        expect(steadyRow.p50Change).toBeCloseTo(2 / 110);
        expect(steadyRow.stable).toBe(true);
        // Same median, but the 95th percentile doubled.
        expect(noisyRow.p50Change).toBe(0);
        expect(noisyRow.p95Change).toBeCloseTo(10 / 15);
        expect(noisyRow.stable).toBe(false);
        expect(idleRow).toMatchObject({ p50Change: 0, p95Change: 0, stable: true });
    });

    test("pools the samples of results by benchmark, protocol and metric", () => {
        const lines = [
            JSON.stringify({ protocol: "sliding", samples: { switch: [1, 2] } }),
            "",
            JSON.stringify({ protocol: "sliding", samples: { switch: [3] } }),
            JSON.stringify({ benchmark: "interaction", samples: { send: [4] } }),
        ];
        expect(pooledSamples(lines)).toEqual({
            "navigation sliding: switch": [1, 2, 3],
            "interaction: send": [4],
        });
    });
});
