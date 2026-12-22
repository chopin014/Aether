/*
 * Compare two benchmark result files, as written to AETHER_BENCHMARK_OUT, metric by metric:
 *
 *   node playwright/e2e/benchmarks/tools/compare-runs.ts first.jsonl second.jsonl [--markdown]
 *
 * For two runs of the same build this measures the noise: a metric is marked stable when its medians differ by at most
 * 5% and its 95th percentiles by at most 10%, and only a stable metric can gate a change. For two builds it shows what
 * moved, to be read against that noise.
 */

import { readFileSync } from "node:fs";

import { compareRuns, pooledSamples } from "../metrics.ts";

const [firstPath, secondPath] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
if (!firstPath || !secondPath) {
    throw new Error("usage: compare-runs.ts <first.jsonl> <second.jsonl> [--markdown]");
}
const markdown = process.argv.includes("--markdown");
const read = (path: string): string[] => readFileSync(path, "utf8").split("\n");
const rows = compareRuns(pooledSamples(read(firstPath)), pooledSamples(read(secondPath)));
const percent = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`;
const table = [
    ["metric", "n", "p50", "Δp50", "p95", "Δp95", "stable"],
    ...rows.map((row) => [
        row.metric,
        row.n.join("/"),
        row.p50.join(" → "),
        percent(row.p50Change),
        row.p95.join(" → "),
        percent(row.p95Change),
        row.stable ? "yes" : "no",
    ]),
];
if (markdown) {
    const [header, ...body] = table;
    console.log(`| ${header.join(" | ")} |\n|${header.map(() => " --- |").join("")}`);
    for (const row of body) console.log(`| ${row.join(" | ")} |`);
} else {
    const widths = table[0].map((_, column) => Math.max(...table.map((row) => row[column].length)));
    for (const row of table) console.log(row.map((cell, column) => cell.padEnd(widths[column])).join("  "));
}
