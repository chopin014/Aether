// What the benchmarks share: seeding the account through the client-server API and watching the page as it runs.
import { type APIRequestContext, type Page } from "@playwright/test";
import { rejectToastIfExists } from "@element-hq/element-web-playwright-common";

import { expect } from "../../element-web-test";
import type { Credentials } from "../../plugins/homeserver";
import { type LongTask } from "./metrics";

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
    await rejectToastIfExists(page, "Verify this device", { timeout: 50 });
    if (await rejectToastIfExists(page, "Turn on key storage", { timeout: 50 })) {
        await page.getByRole("button", { name: "Yes, dismiss" }).click();
    }
    await rejectToastIfExists(page, "Notifications", { timeout: 50 });
}
