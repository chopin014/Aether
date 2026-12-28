// What the benchmarks share: seeding the account through the client-server API and watching the page as it runs.
import { type APIRequestContext, type Page } from "@playwright/test";

import { expect } from "../../element-web-test";
import type { Credentials } from "../../plugins/homeserver";
import { type LongTask } from "./metrics";

/** A sliding sync request's URL. */
export const SYNC_URL = /\/org\.matrix\.simplified_msc3575\/sync\b/;

/** What {@link watchLongTasks} keeps on the page's window. */
export interface LongTaskWindow {
    /** The long tasks the observer has delivered. */
    aetherBenchLongTasks?: LongTask[];
    /**
     * Every long task so far, those the observer has not delivered yet included: it delivers at low priority, so a
     * task that has ended may not have reached the list when it is read.
     */
    aetherBenchLongTasksNow?: () => LongTask[];
}

/** Sends client-server API requests as the seeded user. */
export class Api {
    private txn = 0;

    public constructor(
        private readonly request: APIRequestContext,
        private readonly credentials: Credentials,
    ) {}

    public async createRoom(body: Record<string, unknown>): Promise<string> {
        const response = await this.call("POST", "/_matrix/client/v3/createRoom", body);
        return response.room_id as string;
    }

    /** Send a text message, returning its event id. */
    public async sendMessage(roomId: string, body: string): Promise<string> {
        const txn = `bench-${Date.now()}-${this.txn++}`;
        const response = await this.call(
            "PUT",
            `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txn}`,
            { msgtype: "m.text", body },
        );
        return response.event_id as string;
    }

    public async sendState(roomId: string, type: string, stateKey: string, content: object): Promise<void> {
        await this.call(
            "PUT",
            `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${type}/${encodeURIComponent(stateKey)}`,
            content,
        );
    }

    public async getState(roomId: string, type: string, stateKey = ""): Promise<Record<string, unknown>> {
        return this.call(
            "GET",
            `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${type}/${encodeURIComponent(stateKey)}`,
        );
    }

    public async joinRoom(roomId: string): Promise<void> {
        await this.call("POST", `/_matrix/client/v3/join/${encodeURIComponent(roomId)}`, {});
    }

    public async setAccountData(type: string, content: object): Promise<void> {
        await this.call(
            "PUT",
            `/_matrix/client/v3/user/${encodeURIComponent(this.credentials.userId)}/account_data/${type}`,
            content,
        );
    }

    /** Any GET request, by its path from the homeserver's base URL. */
    public get(path: string): Promise<Record<string, unknown>> {
        return this.call("GET", path);
    }

    private async call(method: "GET" | "POST" | "PUT", path: string, data?: object): Promise<Record<string, unknown>> {
        for (let attempt = 0; ; attempt++) {
            const response = await this.request.fetch(`${this.credentials.homeserverBaseUrl}${path}`, {
                method,
                data,
                headers: { Authorization: `Bearer ${this.credentials.accessToken}` },
            });
            if (response.status() === 429 && attempt < 20) {
                await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
                continue;
            }
            expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
            return (await response.json()) as Record<string, unknown>;
        }
    }
}

/** Counts of what the page asked the homeserver for and what reached it, by when, in wall-clock milliseconds. */
export class HomeserverTraffic {
    private requests: { url: string; startAt: number }[] = [];
    private responses: { url: string; endAt: number; bytes: Promise<number> }[] = [];

    public constructor(page: Page, homeserverUrl: string) {
        page.on("request", (request) => {
            if (request.url().startsWith(homeserverUrl)) {
                this.requests.push({ url: request.url(), startAt: Date.now() });
            }
        });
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
        this.requests = [];
        this.responses = [];
    }

    /** Whether the first sliding sync request the page made carried a position; undefined when it made none. */
    public get startedFromPosition(): boolean | undefined {
        const first = this.requests.find((request) => SYNC_URL.test(request.url));
        return first && new URL(first.url).searchParams.has("pos");
    }

    /**
     * How many sliding sync requests and key queries the page had made by `until`, those given up, failed or still
     * unanswered included, which {@link by} leaves out.
     */
    public madeBy(until: number): { syncRequests: number; keyQueries: number } {
        const made = this.requests.filter((request) => request.startAt <= until);
        return {
            syncRequests: made.filter((request) => SYNC_URL.test(request.url)).length,
            keyQueries: made.filter((request) => /\/keys\/query\b/.test(request.url)).length,
        };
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

/** Run `tasks` with at most `limit` in flight. */
export async function inBatches<T>(
    items: T[],
    limit: number,
    task: (item: T, index: number) => Promise<void>,
): Promise<void> {
    for (let start = 0; start < items.length; start += limit) {
        await Promise.all(items.slice(start, start + limit).map((item, offset) => task(item, start + offset)));
    }
}

/** Record the page's long tasks from the moment each page load starts. */
export async function watchLongTasks(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const win = window as unknown as LongTaskWindow;
        const tasks: LongTask[] = [];
        const record = (entries: PerformanceEntryList): void => {
            for (const entry of entries) tasks.push({ start: entry.startTime, duration: entry.duration });
        };
        const observer = new PerformanceObserver((list) => record(list.getEntries()));
        observer.observe({ type: "longtask", buffered: true });
        win.aetherBenchLongTasks = tasks;
        win.aetherBenchLongTasksNow = (): LongTask[] => {
            // Only entries not delivered yet, so none is counted twice.
            record(observer.takeRecords());
            return tasks;
        };
    });
}

/** Startup marks recorded by the app, in milliseconds since navigation. */
export async function startupMarks(page: Page): Promise<Record<string, number>> {
    return page.evaluate(() =>
        Object.fromEntries(
            performance
                .getEntriesByType("mark")
                .filter((mark) => mark.name.startsWith("aether:startup:"))
                .map((mark) => [mark.name.slice("aether:startup:".length), Math.round(mark.startTime)]),
        ),
    );
}

/** Close the toasts that can cover the room list, such as "Verify this device". */
export async function dismissToasts(page: Page): Promise<void> {
    // One toast is shown at a time, the next once the one before is closed. Each is closed by a click sent straight
    // to its dismissing button: while a toast slides in, which takes longer on a page with its CPU slowed down, the
    // pointer would land on what is around the button.
    for (let closed = 0; closed < 5; closed++) {
        const toast = page
            .locator(".mx_Toast_toast")
            .filter({ hasText: /Verify this device|Turn on key storage|Notifications/ })
            .first();
        if ((await toast.count()) === 0) return;
        const text = await toast.innerText();
        await toast.getByTestId("toast-buttons").locator('button[data-kind="secondary"]').dispatchEvent("click");
        if (text.includes("Turn on key storage")) {
            await page.getByRole("button", { name: "Yes, dismiss" }).dispatchEvent("click");
        }
        // The toast's element can stay for the next toast, so wait for its text to go.
        await expect
            .poll(async () => (await page.locator(".mx_Toast_toast").allInnerTexts()).includes(text), {
                timeout: 5_000,
            })
            .toBe(false)
            .catch(() => undefined);
    }
}

/** The CPU slowdown asked for with `AETHER_BENCHMARK_CPU_THROTTLE`, such as 2 for half speed; 1 for none. */
export function cpuThrottleFromEnv(value = process.env.AETHER_BENCHMARK_CPU_THROTTLE): number {
    const rate = Number(value || 1);
    if (!Number.isFinite(rate) || rate < 1) {
        throw new Error(`AETHER_BENCHMARK_CPU_THROTTLE must be a number of at least 1, not ${value}`);
    }
    return rate;
}

/**
 * Milliseconds a fixed piece of work takes on `page`'s main thread. It runs for over a hundred milliseconds at full
 * speed, as the throttle slows the page down by pausing it at intervals: shorter work can fall between two pauses.
 */
function timeFixedWork(page: Page): Promise<number> {
    return page.evaluate(() => {
        const start = performance.now();
        let sum = 0;
        for (let i = 0; i < 4e7; i++) sum += Math.sqrt(i);
        // Use the result, so the loop cannot be left out.
        return performance.now() - start + (sum < 0 ? 1 : 0);
    });
}

/** The middle of `values`. */
function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Slow `page`'s main thread down `rate` times, as on a slower machine, through DevTools
 * (`Emulation.setCPUThrottlingRate`). The browser keeps the rate across the page's loads and reloads.
 *
 * Checks that it took effect: a fixed piece of work is timed with and without the slowdown, in turns, so that other
 * load on the machine affects both alike. Fails when DevTools refuses the rate or the work is not clearly slower, so a
 * run never reports numbers as slowed down that were not. Run it on a page that is not being measured.
 * @returns the slowdown measured, for the results.
 */
export async function throttleCpu(page: Page, rate: number): Promise<number> {
    if (rate === 1) return 1;
    const session = await page.context().newCDPSession(page);
    // The slowdown has to be clearly there, not exactly `rate`: the measurement is rough on a busy machine.
    const wanted = 1 + (rate - 1) / 4;
    let measured = 0;
    for (let attempt = 0; attempt < 3 && measured < wanted; attempt++) {
        const ratios: number[] = [];
        for (let pair = 0; pair < 5; pair++) {
            await session.send("Emulation.setCPUThrottlingRate", { rate: 1 });
            const plain = await timeFixedWork(page);
            await session.send("Emulation.setCPUThrottlingRate", { rate });
            ratios.push((await timeFixedWork(page)) / plain);
        }
        measured = median(ratios);
    }
    console.log(`[benchmark] CPU slowed down ${rate}x (measured ${measured.toFixed(2)}x)`);
    expect(measured, `CPU throttle of ${rate}x took effect`).toBeGreaterThanOrEqual(wanted);
    // The session is left attached: the rate lasts as long as it does.
    return measured;
}
