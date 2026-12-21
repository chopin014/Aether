/** One benchmark's results: each metric's samples in milliseconds. */
export type Samples = Record<string, number[]>;

/** A long task, in the page's time: when it started and how long it ran, in milliseconds. */
export interface LongTask {
    start: number;
    duration: number;
}

/** A metric's summary: how many samples, their median, 95th percentile and largest. */
export interface MetricSummary {
    n: number;
    p50: number;
    p95: number;
    max: number;
}

/** The `p`th percentile of `samples` by the nearest-rank method; undefined for no samples. */
export function percentile(samples: readonly number[], p: number): number | undefined {
    if (samples.length === 0) return undefined;
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** Each metric with samples, summarised; metrics without any are left out. */
export function summarise(samples: Samples): Record<string, MetricSummary> {
    return Object.fromEntries(
        Object.entries(samples)
            .filter(([, values]) => values.length > 0)
            .map(([metric, values]) => [
                metric,
                {
                    n: values.length,
                    p50: percentile(values, 50)!,
                    p95: percentile(values, 95)!,
                    max: Math.max(...values),
                },
            ]),
    );
}

/** Record `value`, rounded to a whole millisecond, under `metric`. A missing or not-a-number value is left out. */
export function add(samples: Samples, metric: string, value: number | undefined): void {
    if (value === undefined || Number.isNaN(value)) return;
    (samples[metric] ??= []).push(Math.round(value));
}

/** The tasks running at some point from `from` to `to`, a task that started earlier and ran into that time included. */
export function overlapping(tasks: readonly LongTask[], from: number, to: number): LongTask[] {
    return tasks.filter((task) => task.start + task.duration > from && task.start < to);
}

/** The duration of the longest task running at some point from `from` to `to`, whole; 0 for none. */
export function longestOverlapping(tasks: readonly LongTask[], from: number, to: number): number {
    return Math.max(0, ...overlapping(tasks, from, to).map((task) => task.duration));
}

/**
 * The blocking time from `from` to `to`: the part of each task beyond its first 50 ms. Only what falls inside the
 * window counts, for a task that started before it or ends after it.
 */
export function blockingWithin(tasks: readonly LongTask[], from: number, to: number): number {
    return overlapping(tasks, from, to).reduce(
        (sum, task) => sum + Math.max(0, Math.min(task.start + task.duration, to) - Math.max(task.start + 50, from)),
        0,
    );
}

/**
 * `tasks` as they would have run without the benchmark's own work in them: the time each of `probes` spent inside a
 * task is taken out of it. A task left at 50 ms or less would not have been a long task, so it is left out.
 */
export function withoutProbes(tasks: readonly LongTask[], probes: readonly LongTask[]): LongTask[] {
    return tasks
        .map((task) => {
            const end = task.start + task.duration;
            const probed = probes.reduce(
                (sum, probe) =>
                    sum + Math.max(0, Math.min(end, probe.start + probe.duration) - Math.max(task.start, probe.start)),
                0,
            );
            return { start: task.start, duration: task.duration - probed };
        })
        .filter((task) => task.duration > 50);
}

/** How a metric moved between two runs of the same build: its medians, 95th percentiles and their differences. */
export interface MetricComparison {
    metric: string;
    n: [number, number];
    p50: [number, number];
    p95: [number, number];
    /** The difference of the medians, as a fraction of their mean; 0 when both are 0. */
    p50Change: number;
    /** The difference of the 95th percentiles, as a fraction of their mean; 0 when both are 0. */
    p95Change: number;
    /** Whether the two runs agree closely enough for the metric to judge a change: see {@link compareRuns}. */
    stable: boolean;
}

/** `b` against `a` as a fraction of their mean, so neither run counts as the reference. */
function relativeChange(a: number, b: number): number {
    const mean = (a + b) / 2;
    return mean === 0 ? 0 : Math.abs(b - a) / mean;
}

/**
 * Compare the samples of two runs of the same build, metric by metric, for the metrics both have. A metric is stable
 * when its medians differ by at most `p50Limit` and its 95th percentiles by at most `p95Limit`, as fractions of their
 * means: only such a metric can tell a change apart from noise.
 */
export function compareRuns(a: Samples, b: Samples, p50Limit = 0.05, p95Limit = 0.1): MetricComparison[] {
    const first = summarise(a);
    const second = summarise(b);
    return Object.keys(first)
        .filter((metric) => metric in second)
        .map((metric) => {
            const [x, y] = [first[metric], second[metric]];
            const p50Change = relativeChange(x.p50, y.p50);
            const p95Change = relativeChange(x.p95, y.p95);
            return {
                metric,
                n: [x.n, y.n],
                p50: [x.p50, y.p50],
                p95: [x.p95, y.p95],
                p50Change,
                p95Change,
                stable: p50Change <= p50Limit && p95Change <= p95Limit,
            };
        });
}

/**
 * The samples of every result in `lines`, the lines a benchmark appends to `AETHER_BENCHMARK_OUT`, pooled by metric.
 * Each metric is named after its benchmark and sync protocol, so that results of different benchmarks stay apart.
 */
export function pooledSamples(lines: readonly string[]): Samples {
    const pooled: Samples = {};
    for (const line of lines) {
        if (!line.trim()) continue;
        const result = JSON.parse(line) as { benchmark?: string; protocol?: string; samples: Samples };
        const prefix = [result.benchmark ?? "navigation", result.protocol].filter(Boolean).join(" ");
        for (const [metric, values] of Object.entries(result.samples)) {
            (pooled[`${prefix}: ${metric}`] ??= []).push(...values);
        }
    }
    return pooled;
}
