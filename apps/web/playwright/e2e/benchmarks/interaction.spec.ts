/*
 * How quickly Aether answers what people do every day, measured on a local homeserver with an account whose
 * encrypted rooms hold messages really encrypted by another user's client. It runs only when AETHER_BENCHMARK is set:
 *
 *   AETHER_BENCHMARK=1 [AETHER_BENCHMARK_OUT=results.jsonl] [AETHER_BENCHMARK_RUNS=5] \
 *     [AETHER_BENCHMARK_CPU_THROTTLE=2] [AETHER_BENCHMARK_LATENCY_MS=150] [AETHER_BENCHMARK_LABS=...] \
 *     pnpm exec playwright test playwright/e2e/benchmarks/interaction.spec.ts --project=Chrome
 *
 * Metrics, each in milliseconds unless its name says otherwise:
 * - `start: account current` (fresh and warm): from navigation to the room lists covering every room of the
 *   account (the `account_current` startup mark), with the sliding sync requests, `/keys/query` requests and
 *   response bytes it took.
 * - `first open: cold` and `first open: cold, encrypted`: opening a room nobody has opened on this device, outside
 *   the 20 most recent and pointed at by nothing, until its newest message is readable.
 * - `send: echo painted` (and `, encrypted`): from the Enter key going down to the message being readable.
 * - `scroll: wait per page`: wheeling back through history a page at a time, how long the top of the timeline
 *   shows a spinner or nothing more to show.
 * - `catch-up`: the app is cut off from the homeserver while another user sends 50 messages into 10 rooms, half of
 *   them encrypted, and 100 encrypted to-device messages; from reconnecting until the open room shows its newest
 *   message, until every room has its newest event decrypted, and until all the to-device messages are in, with the
 *   longest task and blocking time meanwhile.
 *
 * As in navigation.spec.ts, every timing is taken inside the page from performance.now(), and the readable check
 * (readableTimeline.ts) decides when a message can be read. The other user's client runs in a browser context of its
 * own, so its encryption work is not done on the measured page's main thread.
 */

import { type Browser, type Page, type Route } from "@playwright/test";
import { routeConfigJson } from "@element-hq/element-web-playwright-common";
import type { ClientEvent, MsgType } from "matrix-js-sdk/src/matrix";

import { expect, test } from "../../element-web-test";
import type { Credentials, HomeserverInstance } from "../../plugins/homeserver";
import { Bot } from "../../pages/bot";
import { add, blockingWithin, longestOverlapping, type Samples, summarise, withoutProbes } from "./metrics";
import {
    Api,
    cpuThrottleFromEnv,
    dismissToasts,
    inBatches,
    type LongTaskWindow,
    startupMarks,
    throttleCpu,
    watchLongTasks,
} from "./benchPage";
import { installReadableCheck, type ReadableTarget, type ReadableWindow } from "./readableTimeline";

const enabled = Boolean(process.env.AETHER_BENCHMARK);
const RUNS = Number(process.env.AETHER_BENCHMARK_RUNS ?? 5);
const CPU_THROTTLE = cpuThrottleFromEnv();
// How long each request to the homeserver is held before it is sent, in milliseconds; see navigation.spec.ts.
const LATENCY_MS = Number(process.env.AETHER_BENCHMARK_LATENCY_MS ?? 0);
const EXTRA_LABS = (process.env.AETHER_BENCHMARK_LABS ?? "").split(",").filter(Boolean);
// Rooms that get a message after the cold rooms, so that those are outside the 20 most recent.
const FILLER_ROOMS = 30;
const MESSAGES_PER_ROOM = 15;
// Cold rooms of each kind, plain and encrypted: each can be opened for the first time only once.
const COLD_ROOMS = Number(process.env.AETHER_BENCHMARK_COLD_ROOMS ?? 8);
// Messages sent in each run, into a plain room and into an encrypted one.
const SENDS_PER_RUN = 4;
// Rooms with long histories to scroll back through, one per run, each read back SCROLL_PAGES pages.
const HISTORY_MESSAGES = 300;
const SCROLL_PAGES = 5;
// How long someone reads a page before scrolling to the next, in milliseconds.
const SCROLL_PAUSE_MS = Number(process.env.AETHER_BENCHMARK_SCROLL_PAUSE_MS ?? 500);
// The catch-up: rooms (half encrypted), messages spread over them, and encrypted to-device messages.
const CATCH_UP_ROOMS = 10;
const CATCH_UP_MESSAGES = 50;
const CATCH_UP_TO_DEVICE = 100;
// How long the app is used before a restart, so what it keeps on this device has been written.
const SETTLE_MS = Number(process.env.AETHER_BENCHMARK_SETTLE_MS ?? 3000);
// How long after a measured moment its long tasks still count, in milliseconds.
const AFTER_MS = Number(process.env.AETHER_BENCHMARK_AFTER_MS ?? 300);
// A sliding sync request's URL.
const SYNC_URL = /\/org\.matrix\.simplified_msc3575\/sync\b/;
// The custom type of the to-device messages the catch-up sends.
const TO_DEVICE_TYPE = "org.aether.benchmark";

/** What the measuring keeps on the page's window. */
interface BenchWindow extends ReadableWindow, LongTaskWindow {
    aetherBenchStartAt?: number;
    aetherBenchShownAt?: number;
    aetherBenchInputDelay?: number;
    aetherBenchCancel?: () => void;
    aetherBenchScroll?: { wheelAt?: number; waited: number; doneAt?: number };
    aetherBenchToDevice?: number;
    aetherBenchToDeviceAt?: number;
    aetherBenchAllCurrentAt?: number;
}

/** The rooms the account is seeded with. */
interface Seeded {
    /** A plain room opened at every start, and sent into. */
    destination: ReadableTarget;
    /** Plain rooms with a message after the cold rooms were made. */
    fillers: string[];
    /** Plain rooms with long histories, one per run. */
    histories: ReadableTarget[];
}

/** The rooms seeded once the account has a device for the other user to encrypt to. */
interface SeededWithKeys {
    coldPlain: ReadableTarget[];
    coldEncrypted: ReadableTarget[];
    /** An encrypted room sent into. */
    sendEncrypted: ReadableTarget;
    /** The other user's rooms for the catch-up, the encrypted ones first. */
    catchUp: { roomId: string; encrypted: boolean }[];
}

/** A room and the newest event `count` messages give it: `<name> message <count - 1>`. */
async function seedPlainRoom(api: Api, name: string, count = MESSAGES_PER_ROOM): Promise<ReadableTarget> {
    const roomId = await api.createRoom({ name, preset: "private_chat" });
    let eventId = "";
    for (let i = 0; i < count; i++) eventId = await api.sendMessage(roomId, `${name} message ${i}`);
    return { roomId, eventId, text: `${name} message ${count - 1}` };
}

async function seedAccount(api: Api): Promise<Seeded> {
    const destination = await seedPlainRoom(api, "Bench destination");
    const fillers: string[] = [];
    await inBatches(
        Array.from({ length: FILLER_ROOMS }, (_, i) => i),
        8,
        async (i) => {
            fillers[i] = (await seedPlainRoom(api, `Bench filler ${i}`, 3)).roomId;
        },
    );
    const histories: ReadableTarget[] = [];
    await inBatches(
        Array.from({ length: RUNS }, (_, i) => i),
        4,
        async (i) => {
            histories[i] = await seedPlainRoom(api, `Bench history ${i}`, HISTORY_MESSAGES);
        },
    );
    return { destination, fillers, histories };
}

/**
 * The other user, with its own client and crypto, in a browser context of its own so that its work runs in another
 * renderer than the measured page's.
 */
async function startOtherUser(
    browser: Browser,
    homeserver: HomeserverInstance,
): Promise<{ bot: Bot; close: () => Promise<void> }> {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    // The app's config points at the test homeserver, so the page the client runs in contacts no other server.
    await routeConfigJson(context, homeserver.baseUrl);
    const page = await context.newPage();
    await page.goto("/#/welcome");
    // The client is built from the SDK the app's bundle puts on the window.
    await page.waitForFunction(() => window.matrixcs !== undefined, undefined, { timeout: 60_000 });
    const bot = new Bot(page, homeserver, { displayName: "Bench sender", autoAcceptInvites: false });
    await bot.prepareClient();
    return { bot, close: () => context.close() };
}

/** Wait until the other user's client sees `userId` with `deviceId`, whose keys it can then encrypt to. */
async function waitForDevice(bot: Bot, userId: string, deviceId: string): Promise<void> {
    await expect
        .poll(
            () =>
                bot.evaluate(
                    async (cli, { userId, deviceId }) => {
                        const devices = await cli.getCrypto()!.getUserDeviceInfo([userId], true);
                        return devices.get(userId)?.has(deviceId) ?? false;
                    },
                    { userId, deviceId },
                ),
            { message: "the account's device is known to the other user", timeout: 60_000 },
        )
        .toBe(true);
}

/**
 * The other user makes a room, invites the account, which joins, and sends `count` messages: encrypted with real keys
 * when `encrypted`, so that the server only ever holds `m.room.encrypted` events for them.
 */
async function seedOtherUserRoom(
    bot: Bot,
    api: Api,
    userId: string,
    name: string,
    encrypted: boolean,
    count = MESSAGES_PER_ROOM,
): Promise<ReadableTarget> {
    const roomId = await bot.evaluate(
        async (cli, { name, encrypted }) => {
            const { room_id: roomId } = await cli.createRoom({
                name,
                preset: "private_chat" as never,
                initial_state: encrypted
                    ? [{ type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } }]
                    : [],
            });
            return roomId;
        },
        { name, encrypted },
    );
    await whenAllowed(() => bot.inviteUser(roomId, userId));
    await api.joinRoom(roomId);
    // The other user's client must see the account joined before it sends, or it would not share its keys.
    await bot.evaluate(
        (cli, { roomId, userId }) =>
            new Promise<void>((resolve) => {
                const check = (): void => {
                    if (cli.getRoom(roomId)?.getMember(userId)?.membership === "join") resolve();
                    else setTimeout(check, 50);
                };
                check();
            }),
        { roomId, userId },
    );
    const eventId = await sendFromOtherUser(bot, roomId, name, 0, count);
    return { roomId, eventId, text: `${name} message ${count - 1}` };
}

/**
 * Run `request`, again after a pause each time the homeserver answers that too many were made: Synapse allows a user
 * only a few invites in a row.
 */
async function whenAllowed<T>(request: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await request();
        } catch (error) {
            if (attempt === 60 || !String(error).includes("M_LIMIT_EXCEEDED")) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
    }
}

/** The other user sends messages `from` to `from + count - 1` into `roomId`, returning the last one's id. */
function sendFromOtherUser(bot: Bot, roomId: string, name: string, from: number, count: number): Promise<string> {
    return bot.evaluate(
        async (cli, { roomId, name, from, count }) => {
            let eventId = "";
            for (let i = from; i < from + count; i++) {
                ({ event_id: eventId } = await cli.sendMessage(roomId, {
                    msgtype: "m.text" as MsgType.Text,
                    body: `${name} message ${i}`,
                }));
            }
            return eventId;
        },
        { roomId, name, from, count },
    );
}

/** Check on the server that the other user's messages in `roomId` are all encrypted, and that there are some. */
async function expectEncryptedOnServer(api: Api, roomId: string, sender: string): Promise<void> {
    const { chunk } = (await api.get(
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=50`,
    )) as { chunk: { type: string; sender: string; state_key?: string }[] };
    // The other user's messages, not the room's state it set up.
    const sent = chunk.filter((event) => event.sender === sender && event.state_key === undefined);
    expect(sent.length, `messages the other user sent in ${roomId}`).toBeGreaterThan(0);
    expect(
        sent.map((event) => event.type),
        `the other user's messages in ${roomId} as the server holds them`,
    ).toEqual(sent.map(() => "m.room.encrypted"));
}

async function seedWithKeys(bot: Bot, api: Api, credentials: Credentials, seeded: Seeded): Promise<SeededWithKeys> {
    const sender = (await bot.evaluate((cli) => cli.getUserId()))!;
    const coldPlain: ReadableTarget[] = [];
    const coldEncrypted: ReadableTarget[] = [];
    await inBatches(
        Array.from({ length: COLD_ROOMS }, (_, i) => i),
        4,
        async (i) => {
            coldPlain[i] = await seedPlainRoom(api, `Bench cold ${i}`);
            coldEncrypted[i] = await seedOtherUserRoom(bot, api, credentials.userId, `Bench cold secret ${i}`, true);
        },
    );
    const sendEncrypted = await seedOtherUserRoom(bot, api, credentials.userId, "Bench secret chat", true);
    const catchUp: SeededWithKeys["catchUp"] = [];
    await inBatches(
        Array.from({ length: CATCH_UP_ROOMS }, (_, i) => i),
        4,
        async (i) => {
            const encrypted = i < CATCH_UP_ROOMS / 2;
            const name = `Bench catch-up ${i}`;
            catchUp[i] = {
                roomId: (await seedOtherUserRoom(bot, api, credentials.userId, name, encrypted, 3)).roomId,
                encrypted,
            };
        },
    );
    for (const room of [...coldEncrypted, sendEncrypted, ...catchUp.filter((room) => room.encrypted)]) {
        await expectEncryptedOnServer(api, room.roomId, sender);
    }
    // Every filler room gets a newer message than any cold room, so the cold rooms are not among the most recent.
    await inBatches(seeded.fillers, 8, async (roomId) => {
        await api.sendMessage(roomId, "Bench filler, later");
    });
    return { coldPlain, coldEncrypted, sendEncrypted, catchUp };
}

/** Record when the page's next `start`, and the time `target` is first painted readable after it. */
async function armReadable(page: Page, target: ReadableTarget, start: "enter" | "now"): Promise<void> {
    await page.evaluate(
        ({ wanted, start }) => {
            const win = window as unknown as BenchWindow;
            // An earlier attempt that failed must not keep watching, or record into this one.
            win.aetherBenchCancel?.();
            win.aetherBenchStartAt = undefined;
            win.aetherBenchShownAt = undefined;
            win.aetherBenchInputDelay = undefined;
            let stopWatching: (() => void) | undefined;
            const watch = (): void => {
                stopWatching = win.aetherBenchWatchReadable!(wanted, (at) => {
                    win.aetherBenchShownAt = at;
                    stopWatching?.();
                });
            };
            const onKeyDown = (event: KeyboardEvent): void => {
                if (event.key !== "Enter" || win.aetherBenchStartAt !== undefined) return;
                win.aetherBenchStartAt = performance.now();
                // The event's time stamp is when the browser took it, so this is how long it waited for the page.
                win.aetherBenchInputDelay = Math.max(0, win.aetherBenchStartAt - event.timeStamp);
                watch();
            };
            if (start === "now") {
                win.aetherBenchStartAt = performance.now();
                watch();
            } else {
                document.addEventListener("keydown", onKeyDown, { capture: true });
            }
            win.aetherBenchCancel = (): void => {
                stopWatching?.();
                document.removeEventListener("keydown", onKeyDown, { capture: true });
            };
        },
        { wanted: target, start },
    );
}

/** How an armed measurement went: time to readable, the longest task meanwhile and the input delay, if any. */
interface Timing {
    ms: number;
    longestTask: number;
    inputDelay?: number;
}

/** Wait for an {@link armReadable} measurement to see its target, and read it with its long tasks. */
async function readArmed(page: Page): Promise<Timing> {
    try {
        await page.waitForFunction(
            () => (window as unknown as BenchWindow).aetherBenchShownAt !== undefined,
            undefined,
            {
                timeout: 30_000,
            },
        );
        // Long tasks are reported once they end, so wait for those still running after the message shows.
        await page.waitForTimeout(AFTER_MS);
        const { startAt, shownAt, inputDelay, tasks, probes } = await page.evaluate(() => {
            const win = window as unknown as BenchWindow;
            return {
                startAt: win.aetherBenchStartAt!,
                shownAt: win.aetherBenchShownAt!,
                inputDelay: win.aetherBenchInputDelay,
                tasks: win.aetherBenchLongTasksNow?.() ?? [],
                probes: win.aetherBenchProbes ?? [],
            };
        });
        return {
            ms: Math.round(shownAt - startAt),
            longestTask: Math.round(longestOverlapping(withoutProbes(tasks, probes), startAt, shownAt + AFTER_MS)),
            inputDelay: inputDelay === undefined ? undefined : Math.round(inputDelay),
        };
    } finally {
        await page.evaluate(() => (window as unknown as BenchWindow).aetherBenchCancel?.());
    }
}

/** Record `timing` under `metric`, its longest task and its input delay. */
function addTiming(samples: Samples, metric: string, timing: Timing): void {
    add(samples, metric, timing.ms);
    add(samples, `${metric}, longest task`, timing.longestTask);
    add(samples, `${metric}, input delay`, timing.inputDelay);
}

/** Open `target`'s room by its link, as the app would from a link or a search result, timing it to readable. */
async function timeOpen(page: Page, target: ReadableTarget): Promise<Timing> {
    await armReadable(page, target, "now");
    await page.evaluate((roomId) => {
        window.location.hash = `#/room/${roomId}`;
    }, target.roomId);
    return readArmed(page);
}

/** Open `target`'s room and wait until its newest message is readable, untimed. */
async function openRoom(page: Page, target: ReadableTarget): Promise<void> {
    await timeOpen(page, target);
}

/** Type a message into the open room's composer and time Enter to its row being readable. */
async function timeSend(page: Page, roomId: string, text: string): Promise<Timing> {
    const composer = page.locator(".mx_BasicMessageComposer_input").filter({ visible: true }).first();
    await composer.fill(text);
    await armReadable(page, { roomId, eventId: null, text }, "enter");
    await composer.press("Enter");
    const timing = await readArmed(page);
    // The server's answer replaces the local echo's id; the next message is only sent after that.
    await page.waitForFunction(
        ({ roomId, text }) =>
            [...document.querySelectorAll<HTMLElement>(`main[data-room-id="${roomId}"] [data-event-id^="$"]`)].some(
                (row) => row.textContent?.includes(text),
            ),
        { roomId, text },
        { timeout: 30_000 },
    );
    return timing;
}

/**
 * Wheel back one page of the open room's timeline and measure how long, until scrolling has stopped and the top is
 * filled, the top of the timeline showed a spinner or was held at the very top with nothing more to show.
 */
async function timeScrollPage(page: Page, roomId: string): Promise<Timing & { messagesBack: number }> {
    const scroller = page.locator(`main[data-room-id="${roomId}"] [data-testid='timeline-scroller']`);
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // The number of the seeded message at the top of the view, to tell how far scrolling back really went.
    const topMessage = (): Promise<number> =>
        page.evaluate((roomId) => {
            const main = document.querySelector(`main[data-room-id="${roomId}"]`)!;
            const top = main.querySelector("[data-testid='timeline-scroller']")!.getBoundingClientRect().top;
            const rows = [...main.querySelectorAll<HTMLElement>("[data-event-id]")].filter(
                (row) => row.getBoundingClientRect().bottom > top,
            );
            const numbers = rows.map((row) => Number(/ message (\d+)/.exec(row.textContent ?? "")?.[1] ?? NaN));
            return Math.min(...numbers.filter((n) => !Number.isNaN(n)));
        }, roomId);
    const topBefore = await topMessage();
    await page.evaluate((roomId) => {
        const win = window as unknown as BenchWindow;
        const main = document.querySelector<HTMLElement>(`main[data-room-id="${roomId}"]`)!;
        const scroller = main.querySelector<HTMLElement>("[data-testid='timeline-scroller']")!;
        const state: NonNullable<BenchWindow["aetherBenchScroll"]> = { waited: 0 };
        win.aetherBenchScroll = state;
        let lastScrollAt = 0;
        const onScroll = (): void => {
            lastScrollAt = performance.now();
        };
        // Whether the top of the timeline shows a spinner, or the timeline is held at its very top: either way there
        // is nothing new to read there.
        const waiting = (): boolean => {
            if (scroller.scrollTop <= 1) return true;
            const view = scroller.getBoundingClientRect();
            return [...main.querySelectorAll("[role='progressbar']")].some((spinner) => {
                const rect = spinner.getBoundingClientRect();
                return rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom;
            });
        };
        let waitingSince: number | undefined;
        const frame = (now: number): void => {
            if (waiting()) {
                waitingSince ??= now;
            } else {
                if (waitingSince !== undefined) state.waited += now - waitingSince;
                waitingSince = undefined;
                // Done once scrolling has stopped with the top filled.
                if (now - lastScrollAt > 200 && now - state.wheelAt! > 200) {
                    state.doneAt = now;
                    scroller.removeEventListener("scroll", onScroll, { capture: true });
                    return;
                }
            }
            requestAnimationFrame(frame);
        };
        scroller.addEventListener("scroll", onScroll, { capture: true, passive: true });
        document.addEventListener(
            "wheel",
            () => {
                state.wheelAt = lastScrollAt = performance.now();
                requestAnimationFrame(frame);
            },
            { capture: true, passive: true, once: true },
        );
    }, roomId);
    await page.mouse.wheel(0, -box.height);
    await page.waitForFunction(
        () => (window as unknown as BenchWindow).aetherBenchScroll?.doneAt !== undefined,
        undefined,
        {
            timeout: 30_000,
        },
    );
    await page.waitForTimeout(AFTER_MS);
    const { state, tasks, probes } = await page.evaluate(() => {
        const win = window as unknown as BenchWindow;
        return {
            state: win.aetherBenchScroll!,
            tasks: win.aetherBenchLongTasksNow?.() ?? [],
            probes: win.aetherBenchProbes ?? [],
        };
    });
    return {
        ms: Math.round(state.waited),
        longestTask: Math.round(
            longestOverlapping(withoutProbes(tasks, probes), state.wheelAt!, state.doneAt! + AFTER_MS),
        ),
        messagesBack: topBefore - (await topMessage()),
    };
}

/** Counts of what reached the page from the homeserver, by when each response ended, in wall-clock milliseconds. */
class HomeserverTraffic {
    private responses: { url: string; endAt: number; bytes: Promise<number> }[] = [];

    public constructor(page: Page, homeserverUrl: string) {
        page.on("requestfinished", (request) => {
            if (!request.url().startsWith(homeserverUrl)) return;
            const timing = request.timing();
            this.responses.push({
                url: request.url(),
                // Without a time for the response's end, the moment it is reported stands in for it.
                endAt: timing.responseEnd >= 0 ? timing.startTime + timing.responseEnd : Date.now(),
                bytes: request.sizes().then(
                    (sizes) => sizes.responseBodySize,
                    () => 0,
                ),
            });
        });
    }

    public reset(): void {
        this.responses = [];
    }

    /** What had arrived by `until`: sliding sync responses, key queries and response bytes. */
    public async by(until: number): Promise<{ syncRequests: number; keyQueries: number; bytes: number }> {
        const arrived = this.responses.filter((response) => response.endAt <= until);
        return {
            syncRequests: arrived.filter((response) => SYNC_URL.test(response.url)).length,
            keyQueries: arrived.filter((response) => /\/keys\/query\b/.test(response.url)).length,
            bytes: (await Promise.all(arrived.map((response) => response.bytes))).reduce(
                (sum, bytes) => sum + bytes,
                0,
            ),
        };
    }
}

/**
 * Load the app at `url` (or reload it) and record `start: account current` for `kind`, with what it took from the
 * homeserver. Fails when the app never covers the account, as with a homeserver without sliding sync.
 */
async function measureStart(
    page: Page,
    samples: Samples,
    traffic: HomeserverTraffic,
    kind: "fresh" | "returning" | "warm",
    load: () => Promise<unknown>,
): Promise<void> {
    traffic.reset();
    await load();
    await page.waitForFunction(
        () => performance.getEntriesByName("aether:startup:account_current", "mark").length > 0,
        undefined,
        { timeout: 120_000 },
    );
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);
    const startup = await startupMarks(page);
    const current = startup["account_current"];
    add(samples, `start: account current, ${kind}`, current);
    // Responses can be reported a moment after the page has handled them.
    await page.waitForTimeout(500);
    const took = await traffic.by(timeOrigin + current);
    add(samples, `start: account current, ${kind}, sync requests`, took.syncRequests);
    add(samples, `start: account current, ${kind}, key queries`, took.keyQueries);
    add(samples, `start: account current, ${kind}, response KiB`, took.bytes / 1024);
    for (const [mark, ms] of Object.entries(startup)) add(samples, `start: ${kind}: ${mark}`, ms);
}

/**
 * Cuts the page off from the homeserver and lets it back. While cut off, every request the page makes to the
 * homeserver is held unsent; letting it back sends them all.
 */
class Connection {
    private offline?: { release: () => void; released: Promise<void> };
    private heldSync = 0;

    public constructor(private readonly page: Page) {}

    public async install(homeserverUrl: string): Promise<void> {
        await this.page.route(`${homeserverUrl}/**`, async (route: Route) => {
            const offline = this.offline;
            if (offline) {
                if (SYNC_URL.test(route.request().url())) this.heldSync++;
                await offline.released;
            }
            // The page may have given up on the request meanwhile.
            await route.fallback().catch(() => undefined);
        });
    }

    /**
     * Cut off. A sync request already on its way is not stopped: wait for {@link heldSyncRequests} before anything is
     * sent that the page must not see until it is let back.
     */
    public goOffline(): void {
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        this.offline = { release, released };
        this.heldSync = 0;
    }

    /** How many sync requests were held since cutting off. */
    public get heldSyncRequests(): number {
        return this.heldSync;
    }

    public goOnline(): void {
        const offline = this.offline;
        this.offline = undefined;
        offline?.release();
    }
}

test.describe("interaction benchmark", () => {
    test.skip(!enabled, "Set AETHER_BENCHMARK=1 to run the benchmarks");
    test.use({ displayName: "Bench", labsFlags: ["feature_desktop_shell", ...EXTRA_LABS] });

    test("answers everyday use", async ({
        pageWithCredentials: page,
        request,
        credentials,
        homeserver,
        browser,
    }, testInfo) => {
        test.setTimeout(60 * 60_000);
        const api = new Api(request, credentials);
        const progress = (step: string): void => console.log(`[benchmark interaction] ${step}`);
        progress("seeding");
        const seeded = await seedAccount(api);
        const other = await startOtherUser(browser, homeserver);
        const bot = other.bot;
        progress("seeded plain rooms");
        const samples: Samples = {};
        const traffic = new HomeserverTraffic(page, homeserver.baseUrl);
        if (LATENCY_MS > 0) {
            await page.route(`${homeserver.baseUrl}/**`, async (route) => {
                await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
                await route.fallback();
            });
        }
        let cpuThrottleMeasured = 1;
        if (CPU_THROTTLE > 1) {
            // Checked on a page of the app's origin that is not the app, so the first start is already slowed down.
            await page.goto("/config.json");
            cpuThrottleMeasured = await throttleCpu(page, CPU_THROTTLE);
        }
        await page.addInitScript(installReadableCheck);
        await watchLongTasks(page);

        // Fresh start: nothing is kept on this device yet.
        await measureStart(page, samples, traffic, "fresh", () => page.goto(`/#/room/${seeded.destination.roomId}`));
        await waitForDevice(bot, credentials.userId, credentials.deviceId);
        progress("fresh start measured");

        // The rest of the account is seeded with the app closed, so none of it is open, cached or pointed at.
        await page.goto("about:blank");
        const withKeys = await seedWithKeys(bot, api, credentials, seeded);
        progress("seeded encrypted rooms");

        // Coming back to an account that changed meanwhile: new rooms, a new user's devices, keys waiting.
        await measureStart(page, samples, traffic, "returning", () =>
            page.goto(`/#/room/${seeded.destination.roomId}`),
        );
        await page.waitForTimeout(SETTLE_MS);

        // A step that cannot be done is recorded, and the rest are still measured and saved.
        const failures: Record<string, string> = {};
        const step = async (name: string, measure: () => Promise<void>): Promise<void> => {
            try {
                await measure();
                progress(`${name} measured`);
            } catch (error) {
                failures[name] = String(error).split("\n")[0];
                progress(`${name} failed: ${failures[name]}`);
            }
        };
        // Cold rooms, plain and encrypted in turn, before anything else can open or cache them.
        await step("cold opens", async () => {
            for (let i = 0; i < COLD_ROOMS; i++) {
                addTiming(samples, "first open: cold", await timeOpen(page, withKeys.coldPlain[i]));
                addTiming(samples, "first open: cold, encrypted", await timeOpen(page, withKeys.coldEncrypted[i]));
            }
        });
        await step("warm starts", async () => {
            for (let run = 0; run < RUNS; run++) {
                await page.waitForTimeout(SETTLE_MS);
                await measureStart(page, samples, traffic, "warm", () => page.reload());
            }
            await page.waitForTimeout(SETTLE_MS);
        });
        await step("sends", async () => {
            await dismissToasts(page);
            for (let run = 0; run < RUNS; run++) {
                for (const [room, metric] of [
                    [seeded.destination, "send: echo painted"],
                    [withKeys.sendEncrypted, "send: echo painted, encrypted"],
                ] as const) {
                    await openRoom(page, room);
                    for (let i = 0; i < SENDS_PER_RUN; i++) {
                        const text = `Bench sent ${run}.${i} in ${metric}`;
                        addTiming(samples, metric, await timeSend(page, room.roomId, text));
                    }
                }
            }
        });
        await step("scrolling", async () => {
            for (const history of seeded.histories) {
                await openRoom(page, history);
                await page.waitForTimeout(SETTLE_MS);
                let messagesBack = 0;
                for (let i = 0; i < SCROLL_PAGES; i++) {
                    const timing = await timeScrollPage(page, history.roomId);
                    addTiming(samples, "scroll: wait per page", timing);
                    add(samples, "scroll: messages back per page", timing.messagesBack);
                    messagesBack += timing.messagesBack;
                    await page.waitForTimeout(SCROLL_PAUSE_MS);
                }
                // Further back than the messages a room shows when opened, so history had to be loaded.
                expect(messagesBack, "messages scrolled back over five pages").toBeGreaterThan(50);
            }
        });
        await step("catch-ups", () => measureCatchUps(page, samples, bot, api, credentials, homeserver, withKeys));
        await other.close();

        const summary = {
            runs: RUNS,
            latencyMs: LATENCY_MS,
            cpuThrottle: CPU_THROTTLE,
            cpuThrottleMeasured,
            labs: EXTRA_LABS,
            homeserver: homeserver.baseUrl,
            metrics: summarise(samples),
            failures,
            samples,
        };
        console.log(`\ninteraction benchmark\n${JSON.stringify(summary.metrics, null, 2)}`);
        await testInfo.attach("benchmark-interaction.json", {
            body: JSON.stringify(summary, null, 2),
            contentType: "application/json",
        });
        const out = process.env.AETHER_BENCHMARK_OUT;
        if (out) {
            const { appendFileSync } = await import("node:fs");
            appendFileSync(
                out,
                `${JSON.stringify({ at: new Date().toISOString(), benchmark: "interaction", ...summary })}\n`,
            );
        }
        expect(failures, "steps that could not be measured").toEqual({});
    });
});

/**
 * Catch up {@link RUNS} times: with the first encrypted catch-up room open, the page is cut off, the other user sends
 * {@link CATCH_UP_MESSAGES} messages over the catch-up rooms and {@link CATCH_UP_TO_DEVICE} encrypted to-device
 * messages, starting new room keys in the encrypted rooms, and the page is let back.
 */
async function measureCatchUps(
    page: Page,
    samples: Samples,
    bot: Bot,
    api: Api,
    credentials: Credentials,
    homeserver: HomeserverInstance,
    withKeys: SeededWithKeys,
): Promise<void> {
    const connection = new Connection(page);
    await connection.install(homeserver.baseUrl);
    const rooms = withKeys.catchUp;
    const perRoom = CATCH_UP_MESSAGES / rooms.length;
    const encryptedRooms = rooms.filter((room) => room.encrypted).length;
    let sent = 3;
    for (let run = 0; run < RUNS; run++) {
        const open = rooms[0];
        await page.evaluate((roomId) => {
            window.location.hash = `#/room/${roomId}`;
        }, open.roomId);
        await page.waitForTimeout(SETTLE_MS);
        // Count the to-device messages as the app's client hands them out.
        await page.evaluate((type) => {
            const win = window as unknown as BenchWindow;
            win.aetherBenchToDevice = 0;
            win.aetherBenchToDeviceAt = undefined;
            win.aetherBenchAllCurrentAt = undefined;
            // Listened for once per page load; the count starts again each run.
            const listening = win as unknown as { aetherBenchToDeviceListening?: boolean };
            if (listening.aetherBenchToDeviceListening) return;
            listening.aetherBenchToDeviceListening = true;
            window.mxMatrixClientPeg.get().on("toDeviceEvent" as ClientEvent.ToDeviceEvent, (event) => {
                if (event.getType() === type) win.aetherBenchToDevice = (win.aetherBenchToDevice ?? 0) + 1;
            });
        }, TO_DEVICE_TYPE);

        connection.goOffline();
        // The sync request already waiting at the server is answered by a change to the account, so the next one is
        // made while cut off and held.
        await api.setAccountData("org.aether.benchmark.wake", { run });
        await expect
            .poll(() => connection.heldSyncRequests, { message: "a sync request held while cut off" })
            .toBeGreaterThan(0);

        // New room keys in each encrypted room, then the messages and the to-device messages.
        const name = (i: number): string => `Bench catch-up ${i}`;
        await bot.evaluate(
            async (cli, roomIds) => {
                for (const roomId of roomIds) await cli.getCrypto()!.forceDiscardSession(roomId);
            },
            rooms.filter((room) => room.encrypted).map((room) => room.roomId),
        );
        const last: string[] = [];
        await inBatches(
            rooms.map((room, i) => ({ room, i })),
            rooms.length,
            async ({ room, i }) => {
                last[i] = await sendFromOtherUser(bot, room.roomId, name(i), sent, perRoom);
            },
        );
        sent += perRoom;
        const toDevice = CATCH_UP_TO_DEVICE - encryptedRooms;
        await bot.evaluate(
            async (cli, { userId, deviceId, type, count }) => {
                for (let i = 0; i < count; i++) {
                    const batch = await cli.getCrypto()!.encryptToDeviceMessages(type, [{ userId, deviceId }], { i });
                    if (batch.eventType !== "m.room.encrypted") throw new Error(`to-device sent as ${batch.eventType}`);
                    const contents = new Map([
                        [userId, new Map(batch.batch.map((message) => [message.deviceId, message.payload]))],
                    ]);
                    await cli.sendToDevice(batch.eventType, contents);
                }
            },
            { userId: credentials.userId, deviceId: credentials.deviceId, type: TO_DEVICE_TYPE, count: toDevice },
        );

        const target: ReadableTarget = {
            roomId: open.roomId,
            eventId: last[0],
            text: `${name(0)} message ${sent - 1}`,
        };
        // Watch the client for every room's newest event, decrypted, and for the to-device messages.
        await page.evaluate(
            ({ expected, toDevice }) => {
                const win = window as unknown as BenchWindow;
                const cli = window.mxMatrixClientPeg.get();
                const frame = (now: number): void => {
                    if (win.aetherBenchToDeviceAt === undefined && (win.aetherBenchToDevice ?? 0) >= toDevice) {
                        win.aetherBenchToDeviceAt = now;
                    }
                    if (win.aetherBenchAllCurrentAt === undefined) {
                        const current = expected.every(({ roomId, eventId }) => {
                            const event = cli.getRoom(roomId)?.getLiveTimeline().getEvents().at(-1);
                            return event?.getId() === eventId && event.getType() === "m.room.message";
                        });
                        if (current) win.aetherBenchAllCurrentAt = now;
                    }
                    if (win.aetherBenchToDeviceAt === undefined || win.aetherBenchAllCurrentAt === undefined) {
                        requestAnimationFrame(frame);
                    }
                };
                requestAnimationFrame(frame);
            },
            { expected: rooms.map((room, i) => ({ roomId: room.roomId, eventId: last[i] })), toDevice },
        );
        // The time starts as the page is let back.
        await armReadable(page, target, "now");
        connection.goOnline();
        const openRoomTiming = await readArmed(page);
        await page.waitForFunction(
            () => {
                const win = window as unknown as BenchWindow;
                return win.aetherBenchAllCurrentAt !== undefined && win.aetherBenchToDeviceAt !== undefined;
            },
            undefined,
            { timeout: 60_000 },
        );
        await page.waitForTimeout(AFTER_MS);
        const { startAt, allAt, toDeviceAt, tasks, probes } = await page.evaluate(() => {
            const win = window as unknown as BenchWindow;
            return {
                startAt: win.aetherBenchStartAt!,
                allAt: win.aetherBenchAllCurrentAt!,
                toDeviceAt: win.aetherBenchToDeviceAt!,
                tasks: win.aetherBenchLongTasksNow?.() ?? [],
                probes: win.aetherBenchProbes ?? [],
            };
        });
        const end = Math.max(startAt + openRoomTiming.ms, allAt, toDeviceAt) + AFTER_MS;
        const pageTasks = withoutProbes(tasks, probes);
        add(samples, "catch-up: open room current", openRoomTiming.ms);
        add(samples, "catch-up: all rooms current", allAt - startAt);
        add(samples, "catch-up: to-device in", toDeviceAt - startAt);
        add(samples, "catch-up: longest task", longestOverlapping(pageTasks, startAt, end));
        add(samples, "catch-up: blocking", blockingWithin(pageTasks, startAt, end));
    }
}
