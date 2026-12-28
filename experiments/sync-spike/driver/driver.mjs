// Runs one measured start of either arm against the seeded account and prints one JSON line.
//
//   node driver.mjs rust --bin <sync-spike binary> --session <file> --store <dir> --manifest <file> --label <l>
//   node driver.mjs js --playwright <@playwright/test index.mjs> --app <url> --profile <dir> --manifest <file>
//       --label <l> [--login-token <access token>]
//
// Both arms talk to the homeserver through the latency proxy, whose counters are reset before the run and read after
// it, so requests and bytes are counted the same way for both. The JS arm is Aether's own production web build in
// Chromium with a persistent profile, so its IndexedDB stores (sync cache, crypto store) survive between runs the way
// the desktop app's do.

import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

import { pageProbe } from "./probe.mjs";

const PROXY = process.env.SPIKE_PROXY ?? "http://127.0.0.1:18761";
const TICKS = 100; // USER_HZ on Linux

function args(list) {
    const out = {};
    for (let i = 0; i < list.length; i++) {
        if (!list[i].startsWith("--")) continue;
        const key = list[i].slice(2);
        const value = list[i + 1] && !list[i + 1].startsWith("--") ? list[++i] : true;
        out[key] = value;
    }
    return out;
}

/** Every live descendant of `root`, from /proc. */
function descendants(root) {
    const children = new Map();
    for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        try {
            const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
            const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
            if (!children.has(ppid)) children.set(ppid, []);
            children.get(ppid).push(Number(entry));
        } catch {
            // Gone already.
        }
    }
    const out = [];
    const queue = [root];
    while (queue.length) {
        for (const child of children.get(queue.shift()) ?? []) {
            out.push(child);
            queue.push(child);
        }
    }
    return out;
}

/** CPU seconds (user + system, including reaped children) and resident MiB of one process. */
function usage(pid) {
    try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        // Fields after the command, zero-based from `state`: utime 11, stime 12, cutime 13, cstime 14, rss 21.
        const cpu = (Number(fields[11]) + Number(fields[12]) + Number(fields[13]) + Number(fields[14])) / TICKS;
        const rssMiB = (Number(fields[21]) * 4096) / 1048576;
        return { cpu, rssMiB };
    } catch {
        return { cpu: 0, rssMiB: 0 };
    }
}

/** Samples the summed RSS and CPU of this process's descendants until stopped. */
function sampler() {
    let peakRss = 0;
    const lastCpu = new Map();
    const sample = () => {
        let rss = 0;
        for (const pid of descendants(process.pid)) {
            const u = usage(pid);
            rss += u.rssMiB;
            lastCpu.set(pid, u.cpu);
        }
        peakRss = Math.max(peakRss, rss);
    };
    const timer = setInterval(sample, 50);
    sample();
    return {
        cpuSeconds: () => {
            sample();
            return [...lastCpu.values()].reduce((a, b) => a + b, 0);
        },
        stop: () => {
            clearInterval(timer);
            return Math.round(peakRss * 10) / 10;
        },
    };
}

async function proxy(path, method = "GET") {
    const response = await fetch(PROXY + "/__spike/" + path, { method });
    return response.json();
}

function summariseRequests(records) {
    const sum = (list, key) => list.reduce((a, r) => a + r[key] + (key === "resp_bytes" ? r.resp_header_bytes : 0), 0);
    const sync = records.filter((r) => r.path.endsWith("/sync"));
    return {
        requests: records.length,
        sync_requests: sync.length,
        keys_query: records.filter((r) => r.path.endsWith("/keys/query")).length,
        to_device_requests: records.filter((r) => r.path.includes("/sendToDevice/")).length,
        bytes_down: sum(records, "resp_bytes"),
        bytes_up: sum(records, "req_bytes"),
        sync_bytes_down: sum(sync, "resp_bytes"),
        paths: Object.entries(
            records.reduce((acc, r) => {
                const key = r.method + " " + r.path.replace(/![^/]+|%21[^/]+|\$[^/]+|%24[^/]+|@[^/]+|%40[^/]+/g, "*");
                acc[key] = (acc[key] ?? 0) + 1;
                return acc;
            }, {}),
        ).sort((a, b) => b[1] - a[1]),
    };
}

async function runRust(opts) {
    await proxy("reset", "POST");
    const started = performance.now();
    const usageSampler = sampler();
    const child = spawn(
        opts.bin,
        [
            "run",
            "--hs",
            PROXY,
            "--session",
            opts.session,
            "--store",
            opts.store,
            "--manifest",
            opts.manifest,
            "--label",
            opts.label,
            "--settle-ms",
            String(opts["settle-ms"] ?? 3000),
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
    );
    let stdout = "";
    child.stdout.on("data", (d) => (stdout += d));
    const code = await new Promise((resolve) => child.on("exit", resolve));
    const wall = performance.now() - started;
    const peakRss = usageSampler.stop();
    const result = JSON.parse(stdout.trim().split("\n").pop());
    const records = (await proxy("stats")).requests;
    return {
        ...result,
        exit_code: code,
        driver_wall_ms: Math.round(wall),
        peak_rss_sampled_mib: peakRss,
        network: summariseRequests(records),
    };
}

async function runJs(opts) {
    const { chromium } = await import(opts.playwright);
    const manifest = JSON.parse(readFileSync(opts.manifest, "utf8"));
    await proxy("reset", "POST");
    const usageSampler = sampler();
    const started = performance.now();
    const context = await chromium.launchPersistentContext(opts.profile, {
        headless: true,
        locale: "en-US",
        viewport: { width: 1280, height: 800 },
        args: ["--mute-audio"],
    });
    const launched = performance.now();
    await context.addInitScript(pageProbe, manifest);
    const page = context.pages()[0] ?? (await context.newPage());
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");

    if (opts["login-token"]) {
        await page.goto(opts.app);
        await page.waitForFunction(() => typeof window.mxLoginWithAccessToken === "function", null, { timeout: 60000 });
        await page.evaluate(([hs, token]) => window.mxLoginWithAccessToken(hs, token), [PROXY, opts["login-token"]]);
        await page.waitForTimeout(2000);
        await page.reload();
    } else {
        await page.goto(opts.app);
    }
    const timeoutMs = Number(opts["timeout-s"] ?? 180) * 1000;
    let probe = null;
    try {
        await page.waitForFunction(() => window.__spike?.t?.done !== undefined, null, {
            timeout: timeoutMs,
            polling: 50,
        });
    } catch {
        // Recorded as not done below.
    }
    probe = await page.evaluate(() => window.__spike ?? null);
    const marks = await page.evaluate(() =>
        Object.fromEntries(
            performance
                .getEntriesByType("mark")
                .filter((m) => m.name.startsWith("aether:startup:"))
                .map((m) => [m.name.slice("aether:startup:".length), Math.round(m.startTime)]),
        ),
    );
    const metricsAtDone = Object.fromEntries(
        (await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]),
    );
    const cpuAtDone = usageSampler.cpuSeconds();
    await page.waitForTimeout(Number(opts["settle-ms"] ?? 3000));
    await context.close();
    const wall = performance.now() - started;
    const peakRss = usageSampler.stop();
    const records = (await proxy("stats")).requests;
    return {
        arm: "js",
        label: opts.label,
        milestones: probe?.t ?? null,
        startup_marks: marks,
        joined_rooms: probe?.joined ?? null,
        missing_targets: probe?.missingTargets ?? null,
        browser_launch_ms: Math.round(launched - started),
        renderer_main_thread_task_s: Math.round(metricsAtDone.TaskDuration * 1000) / 1000,
        renderer_script_s: Math.round(metricsAtDone.ScriptDuration * 1000) / 1000,
        js_heap_used_mib: Math.round((metricsAtDone.JSHeapUsedSize / 1048576) * 10) / 10,
        cpu_s_at_done_all_processes: Math.round(cpuAtDone * 1000) / 1000,
        driver_wall_ms: Math.round(wall),
        peak_rss_sampled_mib: peakRss,
        network: summariseRequests(records),
    };
}

const [mode, ...rest] = process.argv.slice(2);
const opts = args(rest);
const result = mode === "rust" ? await runRust(opts) : await runJs(opts);
console.log(JSON.stringify(result));
