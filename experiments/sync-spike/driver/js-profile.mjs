// Attribution only (profiling slows the page, so its times are not results): records a V8 CPU profile of Aether's
// renderer main thread during one start, until the account is current, and splits the sampled time by the module
// each sample's function belongs to: sync, crypto, the rest of the app, the UI library, garbage collection.
//
//   node js-profile.mjs --playwright <index.mjs> --app <url> --webapp <dir of the served build> --profile <dir>
//       --manifest <file>
//
// The build is webpack output without minification, so every module in a bundle starts with a `/***/ "<path>"`
// header line; a sample's line number tells which module it is in.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) opts[argv[i].slice(2)] = argv[i + 1];
const manifest = JSON.parse(readFileSync(opts.manifest, "utf8"));
const { pageProbe } = await import("./probe.mjs");

const moduleIndex = new Map();
function moduleAt(url, line) {
    const file = path.basename(new URL(url).pathname);
    if (!moduleIndex.has(file)) {
        const headers = [];
        let found = null;
        for (const dir of readdirSync(path.join(opts.webapp, "bundles"))) {
            try {
                found = readFileSync(path.join(opts.webapp, "bundles", dir, file), "utf8");
                break;
            } catch {
                // Not in this bundle directory.
            }
        }
        if (found) {
            found.split("\n").forEach((text, i) => {
                const m = /^\/\*\*\*\/ "([^"]+)"/.exec(text);
                if (m) headers.push([i, m[1]]);
            });
        }
        moduleIndex.set(file, headers);
    }
    const headers = moduleIndex.get(file);
    let lo = 0;
    let hi = headers.length - 1;
    let best = null;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (headers[mid][0] <= line) {
            best = headers[mid][1];
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return best ?? file;
}

function category(frame) {
    const { url, functionName } = frame;
    if (!url) {
        if (functionName === "(garbage collector)") return "gc";
        if (functionName === "(idle)") return "idle";
        if (functionName === "(program)") return "program (native, layout, style)";
        return "native builtins";
    }
    if (url.startsWith("wasm://")) return "crypto (wasm)";
    if (!url.includes("/bundles/")) return "other script";
    const mod = moduleAt(url, frame.lineNumber);
    if (mod.includes("matrix-sdk-crypto-wasm")) return "crypto (wasm bindings)";
    if (mod.includes("matrix-js-sdk") && mod.includes("/rust-crypto/")) return "crypto (js-sdk glue)";
    if (mod.includes("matrix-js-sdk")) {
        if (/sliding-sync|\/sync|sync-accumulator|event-mapper/.test(mod)) return "sync (js-sdk)";
        return "js-sdk models and other";
    }
    if (/src\/sliding-sync\/|SlidingSyncManager|src\/notifications\//.test(mod))
        return "sync (Aether glue, cache, counts)";
    if (/react-dom|scheduler|\/react\//.test(mod)) return "UI library (React)";
    if (mod.startsWith("./src/") || mod.startsWith("../../packages/") || mod.startsWith("./res/"))
        return "Aether UI and app";
    return "other libraries";
}

const { chromium } = await import(opts.playwright);
const context = await chromium.launchPersistentContext(opts.profile, { headless: true, locale: "en-US" });
await context.addInitScript(pageProbe, manifest);
const page = context.pages()[0] ?? (await context.newPage());
const cdp = await context.newCDPSession(page);
await cdp.send("Profiler.enable");
await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
await cdp.send("Profiler.start");
await page.goto(opts.app);
await page.waitForFunction(() => window.__spike?.t?.done !== undefined, null, { timeout: 300000, polling: 100 });
const { profile } = await cdp.send("Profiler.stop");
const probe = await page.evaluate(() => window.__spike.t);
await page.waitForTimeout(3000);
await context.close();

const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const totals = {};
let total = 0;
profile.samples.forEach((id, i) => {
    const ms = (profile.timeDeltas[i] ?? 0) / 1000;
    const cat = category(byId.get(id).callFrame);
    totals[cat] = (totals[cat] ?? 0) + ms;
    if (cat !== "idle") total += ms;
});
const busy = Object.fromEntries(
    Object.entries(totals)
        .filter(([k]) => k !== "idle")
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => [k, { ms: Math.round(v), share: Math.round((v / total) * 1000) / 10 }]),
);
const syncAndCrypto = Object.entries(totals)
    .filter(([k]) => k.startsWith("sync") || k.startsWith("crypto"))
    .reduce((a, [, v]) => a + v, 0);
console.log(
    JSON.stringify({
        milestones_under_profiler: probe,
        busy_ms: Math.round(total),
        sync_and_crypto_ms: Math.round(syncAndCrypto),
        sync_and_crypto_share: Math.round((syncAndCrypto / total) * 1000) / 10,
        by_category: busy,
    }),
);
