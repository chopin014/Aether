/*
 * Whether starting from a saved sliding sync position (`feature_sliding_sync_resume`) is worth it, measured on a local
 * homeserver with a large account: 1,000 joined rooms in all, 5 Spaces of 40 channels, 30 encrypted direct messages,
 * 20 encrypted rooms and 300 other users with devices. It runs only when AETHER_BENCHMARK is set:
 *
 *   AETHER_BENCHMARK=1 [AETHER_BENCHMARK_OUT=results.jsonl] [AETHER_BENCHMARK_RUNS=30] \
 *     [AETHER_BENCHMARK_LATENCY_MS=150] [AETHER_BENCHMARK_CPU_THROTTLE=1] [AETHER_BENCHMARK_SAME=1] \
 *     pnpm exec playwright test playwright/e2e/benchmarks/resume-start.spec.ts --project=Chrome
 *
 * Two devices of the same account, each with a browser context and so a cache of its own, start the app in turns on the
 * same room, one with the lab off and one with it on; which goes first changes every run. The device not starting has
 * the app closed. Nothing changes on the account between starts.
 *
 * With AETHER_BENCHMARK_SAME=1 the lab is off on both devices, which measures the noise between them.
 *
 * Metrics, for each device, in milliseconds unless the name says otherwise:
 * - `account current`: from navigation to the room lists covering every room of the account and the client having them
 *   all, those saved on the device included, with the sliding sync requests, `/keys/query` requests and response KiB it
 *   took. The `made` counts include requests without an answer.
 * - `destination text`: from navigation to the room's newest message being readable.
 * - `longest task` and `blocking`: the main thread from navigation until a second after the account is current.
 */

import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { type Browser, type BrowserContext, type Page } from "@playwright/test";
import { populateLocalStorageWithCredentials, routeConfigJson } from "@element-hq/element-web-playwright-common";

import { expect, test } from "../../element-web-test";
import type { Credentials, HomeserverInstance } from "../../plugins/homeserver";
import {
    Api,
    cpuThrottleFromEnv,
    HomeserverTraffic,
    inBatches,
    type LongTaskWindow,
    startupMarks,
    throttleCpu,
    watchLongTasks,
} from "./benchPage";
import { add, blockingWithin, longestOverlapping, type Samples, summarise, withoutProbes } from "./metrics";
import { installReadableCheck, type ReadableTarget, type ReadableWindow } from "./readableTimeline";

const enabled = Boolean(process.env.AETHER_BENCHMARK);
const RUNS = Number(process.env.AETHER_BENCHMARK_RUNS ?? 30);
const CPU_THROTTLE = cpuThrottleFromEnv();
// How long each request to the homeserver is held before it is sent, in milliseconds; see navigation.spec.ts.
const LATENCY_MS = Number(process.env.AETHER_BENCHMARK_LATENCY_MS ?? 150);
// How long the app is used before it is closed, so what it keeps on this device has been written.
const SETTLE_MS = Number(process.env.AETHER_BENCHMARK_SETTLE_MS ?? 3000);
const SAME = Boolean(process.env.AETHER_BENCHMARK_SAME);
// The lab is kept per device only, so a config file cannot turn it on.
const RESUME_LAB_KEY = "mx_labs_feature_feature_sliding_sync_resume";

const SPACES = 5;
const CHANNELS_PER_SPACE = 40;
const DIRECT_MESSAGES = 30;
const ENCRYPTED_ROOMS = 20;
const USERS = 300;
const TOTAL_ROOMS = Number(process.env.AETHER_BENCHMARK_ROOMS ?? 1000);
// The destination's messages; every other room gets only a few, as only its newest are ever loaded.
const DESTINATION_MESSAGES = 15;
const MESSAGES_PER_ROOM = 3;
const ENCRYPTION = { type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } };

interface BenchWindow extends ReadableWindow, LongTaskWindow {
    aetherBenchTextAt?: number;
    /** The joined rooms the client had once the account was current, and when. */
    aetherBenchCurrent?: { at: number; joined: string[] };
}

/** One of the account's devices, starting the app with or without the lab. */
interface Device {
    name: string;
    resume: boolean;
    page: Page;
    context: BrowserContext;
    traffic: HomeserverTraffic;
    cpuThrottleMeasured: number;
}

const unpadded = (bytes: Buffer): string => bytes.toString("base64").replace(/=+$/, "");

/** Give `user`'s device identity keys, signed as a client would, so that it is there to be queried and tracked. */
async function uploadDeviceKeys(homeserver: HomeserverInstance, user: Credentials): Promise<void> {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    // The raw key is the last 32 bytes of its DER encoding.
    const ed25519 = unpadded(publicKey.export({ type: "spki", format: "der" }).subarray(-32));
    // Written with its keys in order, as canonical JSON, which is what is signed.
    const keys = {
        algorithms: ["m.olm.v1.curve25519-aes-sha2", "m.megolm.v1.aes-sha2"],
        device_id: user.deviceId,
        keys: { [`curve25519:${user.deviceId}`]: unpadded(randomBytes(32)), [`ed25519:${user.deviceId}`]: ed25519 },
        user_id: user.userId,
    };
    const signature = unpadded(sign(null, Buffer.from(JSON.stringify(keys)), privateKey));
    await homeserver.csApi.request("POST", "/v3/keys/upload", user.accessToken, {
        device_keys: { ...keys, signatures: { [user.userId]: { [`ed25519:${user.deviceId}`]: signature } } },
    });
}

/** Seed the account and return the room every start opens. */
async function seedLargeAccount(
    api: Api,
    homeserver: HomeserverInstance,
    credentials: Credentials,
    progress: (step: string) => void,
): Promise<ReadableTarget> {
    const seedRoom = async (name: string, extra: Record<string, unknown> = {}): Promise<string> => {
        const roomId = await api.createRoom({ name, preset: "private_chat", ...extra });
        for (let i = 0; i < MESSAGES_PER_ROOM; i++) await api.sendMessage(roomId, `${name} message ${i}`);
        return roomId;
    };
    const indices = (length: number): number[] => Array.from({ length }, (_, i) => i);

    const users: Credentials[] = [];
    await inBatches(indices(USERS), 8, async (i) => {
        users[i] = await homeserver.registerUser(`bench_member_${i}`, "bench_member_password", `Member ${i}`);
        await uploadDeviceKeys(homeserver, users[i]);
    });
    progress("seeded users");
    const join = (roomId: string, user: Credentials): Promise<unknown> =>
        homeserver.csApi.request("POST", `/v3/join/${encodeURIComponent(roomId)}`, user.accessToken, {});

    // Every other user shares an encrypted room with the account, so its client tracks all their devices.
    await inBatches(indices(ENCRYPTED_ROOMS), 4, async (i) => {
        const roomId = await seedRoom(`Bench secret ${i}`, { preset: "public_chat", initial_state: [ENCRYPTION] });
        for (const user of users.filter((_, u) => u % ENCRYPTED_ROOMS === i)) await join(roomId, user);
    });
    const direct: Record<string, string[]> = {};
    await inBatches(indices(DIRECT_MESSAGES), 4, async (i) => {
        const roomId = await api.createRoom({
            preset: "trusted_private_chat",
            is_direct: true,
            invite: [users[i].userId],
            initial_state: [ENCRYPTION],
        });
        await join(roomId, users[i]);
        direct[users[i].userId] = [roomId];
    });
    await api.setAccountData("m.direct", direct);
    progress("seeded encrypted rooms");

    for (let s = 0; s < SPACES; s++) {
        const spaceId = await api.createRoom({
            name: `Bench server ${s}`,
            preset: "private_chat",
            creation_content: { type: "m.space" },
        });
        await inBatches(indices(CHANNELS_PER_SPACE), 8, async (c) => {
            const roomId = await seedRoom(`server ${s} channel ${c}`);
            const via = [credentials.homeServer];
            await api.sendState(spaceId, "m.space.child", roomId, { via, order: String(c).padStart(3, "0") });
            await api.sendState(roomId, "m.space.parent", spaceId, { via, canonical: true });
        });
    }
    progress("seeded Spaces");

    // The destination and the Spaces themselves are among the account's rooms.
    const others = TOTAL_ROOMS - SPACES * (CHANNELS_PER_SPACE + 1) - DIRECT_MESSAGES - ENCRYPTED_ROOMS - 1;
    await inBatches(indices(others), 8, async (i) => {
        await seedRoom(`Bench room ${i}`);
    });
    const name = "Bench destination";
    const roomId = await api.createRoom({ name, preset: "private_chat" });
    let eventId = "";
    for (let i = 0; i < DESTINATION_MESSAGES; i++) eventId = await api.sendMessage(roomId, `${name} message ${i}`);
    progress("seeded rooms");
    return { roomId, eventId, text: `${name} message ${DESTINATION_MESSAGES - 1}` };
}

/** Log the account in on a new device, in a browser context of its own, with the app not started yet. */
async function openDevice(
    browser: Browser,
    homeserver: HomeserverInstance,
    credentials: Credentials,
    destination: ReadableTarget,
    { name, resume }: { name: string; resume: boolean },
): Promise<Device> {
    const session = await homeserver.loginUser(credentials.userId, credentials.password!);
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    await routeConfigJson(context, homeserver.baseUrl, {}, ["feature_desktop_shell"]);
    const page = await context.newPage();
    // A page of the app's origin that is not the app, so the first start is already slowed down.
    await page.goto("/config.json");
    const cpuThrottleMeasured = await throttleCpu(page, CPU_THROTTLE);
    await populateLocalStorageWithCredentials(page, session);
    if (resume) await page.addInitScript((key) => localStorage.setItem(key, "true"), RESUME_LAB_KEY);
    if (LATENCY_MS > 0) {
        await page.route(`${homeserver.baseUrl}/**`, async (route) => {
            await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
            // The page may have given up on the request meanwhile.
            await route.fallback().catch(() => undefined);
        });
    }
    await page.addInitScript(installReadableCheck);
    await watchLongTasks(page);
    await page.addInitScript(
        ({ wanted, rooms }) => {
            const win = window as unknown as BenchWindow;
            win.aetherBenchWatchReadable!(wanted, (at) => {
                win.aetherBenchTextAt ??= at;
            });
            // The lists cover every room at the mark, but rooms saved on this device may still be being restored then.
            const frame = (now: number): void => {
                const covered = performance.getEntriesByName("aether:startup:account_current").length > 0;
                const joined = covered
                    ? window.mxMatrixClientPeg
                          .get()
                          .getRooms()
                          .filter((room) => room.getMyMembership() === "join")
                          .map((room) => room.roomId)
                    : [];
                if (covered && joined.length >= rooms) win.aetherBenchCurrent = { at: now, joined: joined.sort() };
                else requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
        },
        { wanted: destination, rooms: TOTAL_ROOMS },
    );
    return {
        name,
        resume,
        page,
        context,
        traffic: new HomeserverTraffic(page, homeserver.baseUrl),
        cpuThrottleMeasured,
    };
}

/** Start the app on `device`, record how it went into `samples`, if given, and close the app again. */
async function start(
    device: Device,
    destination: ReadableTarget,
    joined: readonly string[],
    samples?: Samples,
): Promise<void> {
    const { page, traffic, name } = device;
    traffic.reset();
    await page.goto(`/#/room/${destination.roomId}`);
    await page.waitForFunction(
        () => {
            const win = window as unknown as BenchWindow;
            return win.aetherBenchCurrent !== undefined && win.aetherBenchTextAt !== undefined;
        },
        undefined,
        { timeout: 180_000 },
    );
    // Long tasks are reported once they end, and a second after the start still counts.
    await page.waitForTimeout(Math.max(SETTLE_MS, 1500));
    const marks = await startupMarks(page);
    const seen = await page.evaluate(() => {
        const win = window as unknown as BenchWindow;
        return {
            timeOrigin: performance.timeOrigin,
            textAt: win.aetherBenchTextAt!,
            current: win.aetherBenchCurrent!,
            tasks: win.aetherBenchLongTasksNow!(),
            probes: win.aetherBenchProbes ?? [],
        };
    });
    const current = seen.current.at;
    const answered = await traffic.by(seen.timeOrigin + current);
    const made = traffic.madeBy(seen.timeOrigin + current);
    await page.goto("about:blank");
    // Being quick is worth nothing if the account is not all there.
    expect(seen.current.joined, `${name}: the joined rooms once the account is current`).toEqual(joined);
    if (!samples) return;
    // A start that did not go on from a saved position says nothing about the lab.
    expect(traffic.startedFromPosition, `${name}: the first sync request carries a saved position`).toBe(device.resume);

    const record = (metric: string, value: number): void => add(samples, `${name}: ${metric}`, value);
    record("account current", current);
    record("account current, sync requests", answered.syncRequests);
    record("account current, sync requests made", made.syncRequests);
    record("account current, key queries", answered.keyQueries);
    record("account current, key queries made", made.keyQueries);
    record("account current, response KiB", answered.bytes / 1024);
    record("destination text", seen.textAt);
    const tasks = withoutProbes(seen.tasks, seen.probes);
    record("longest task", longestOverlapping(tasks, 0, current + 1000));
    record("blocking", blockingWithin(tasks, 0, current + 1000));
    for (const [mark, ms] of Object.entries(marks)) record(`mark ${mark}`, ms);
}

test.describe("resumed start benchmark", () => {
    test.skip(!enabled, "Set AETHER_BENCHMARK=1 to run the benchmarks");
    test.use({ displayName: "Bench" });

    test("starts a large account from its saved position", async ({ request, credentials, homeserver, browser }) => {
        test.setTimeout(3 * 60 * 60_000);
        const progress = (step: string): void => console.log(`[benchmark resume start] ${step}`);
        const api = new Api(request, credentials);
        const destination = await seedLargeAccount(api, homeserver, credentials, progress);
        const joined = ((await api.get("/_matrix/client/v3/joined_rooms")) as { joined_rooms: string[] }).joined_rooms;
        joined.sort();
        expect(joined).toHaveLength(TOTAL_ROOMS);

        const devices: Device[] = [];
        for (const arm of SAME
            ? [
                  { name: "first", resume: false },
                  { name: "second", resume: false },
              ]
            : [
                  { name: "resume off", resume: false },
                  { name: "resume on", resume: true },
              ]) {
            devices.push(await openDevice(browser, homeserver, credentials, destination, arm));
        }
        // The first start fills the device's cache and the second takes in the account's other new device.
        for (const device of [...devices, ...devices]) {
            await start(device, destination, joined);
            progress(`${device.name} prepared`);
        }

        const samples: Samples = {};
        for (let run = 0; run < RUNS; run++) {
            for (const device of run % 2 ? [...devices].reverse() : devices) {
                await start(device, destination, joined, samples);
            }
            progress(`run ${run + 1} of ${RUNS}`);
        }

        const summary = {
            runs: RUNS,
            rooms: joined.length,
            latencyMs: LATENCY_MS,
            cpuThrottle: CPU_THROTTLE,
            cpuThrottleMeasured: devices.map((device) => device.cpuThrottleMeasured),
            metrics: summarise(samples),
            samples,
        };
        console.log(`\nresume start benchmark\n${JSON.stringify(summary.metrics, null, 2)}`);
        const out = process.env.AETHER_BENCHMARK_OUT;
        if (out) {
            const { appendFileSync } = await import("node:fs");
            const line = { at: new Date().toISOString(), benchmark: "resume start", ...summary };
            appendFileSync(out, `${JSON.stringify(line)}\n`);
        }
        for (const device of devices) await device.context.close();
    });
});
