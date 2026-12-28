/**
 * Crash tests for resumable sliding sync: the renderer is killed at each point of applying and saving a response, and
 * the next start must resume only from a position whose data is fully on disk, lose nothing the server sent and
 * acknowledge nothing it did not keep.
 *
 * Each cycle holds the request carrying the saved position P0, has another user send encrypted messages with a new
 * room key (so the key arrives as a to-device message with them), plain messages, a read receipt, account data and
 * numbered to-device markers, then lets the server answer with P1. The page is parked at the cut under test (see
 * resumeCrashProbes.ts) and crashed through DevTools. A new page in the same browser context then reads the disk on a
 * blank page of the app's origin before the app starts, and the next start is checked: the position it sends, the
 * markers the server delivers again, every message decrypted with the plaintext sent, and each changed room's newest
 * events against what a separate device of the same account reads from the server.
 *
 * Runs only with AETHER_RESUME_CRASH=1, against a Synapse already running (AETHER_EXTERNAL_SYNAPSE, see
 * docs/playwright.md): no container is started. Run it on a production build, one worker, no retries.
 *
 * Options:
 * - AETHER_RESUME_CRASH_RUNS: crashes per cut (20).
 * - AETHER_RESUME_CRASH_RANDOM: random kills, with no barrier, after the cuts (200).
 * - AETHER_RESUME_CRASH_SEED: the random seed (a new one each run, printed).
 * - AETHER_RESUME_CRASH_CUTS: only these cuts, comma separated, with `random`, `rejected-position` and `hung-restore`.
 * - AETHER_RESUME_CRASH_OUT: append each cycle's result to this file, as a line of JSON.
 * - AETHER_RESUME_CRASH_WAIT_LOCK=1: wait out the crashed page's session lock ping (15 s) instead of clearing it.
 * - AETHER_RESUME_CRASH_FORWARD_EARLY=1: let a request that acknowledges a response before it is saved reach the
 *   server, to show what that loses. By default it is held back, and the cycle fails all the same.
 *
 * Results record the cut, the phase reached, the seed and the response generation, and positions only as short
 * hashes. No token is ever logged.
 */

import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { type Browser, type BrowserContext, type CDPSession, type Page, type Route } from "@playwright/test";
import { routeConfigJson } from "@element-hq/element-web-playwright-common";
import { type MsgType } from "matrix-js-sdk/src/matrix";

import { test as base, expect } from "../../element-web-test";
import { Bot } from "../../pages/bot";
import type { Credentials, HomeserverInstance } from "../../plugins/homeserver";
import { externalSynapse } from "../../plugins/homeserver/externalSynapse";
import { Api, inBatches } from "../benchmarks/benchPage";
import {
    CUTS,
    type Cut,
    installProbes,
    P1_CUTS,
    type ProbeArm,
    type ProbeSignal,
    readDurable,
} from "./resumeCrashProbes";

const enabled = process.env.AETHER_RESUME_CRASH === "1";
const RUNS = Number(process.env.AETHER_RESUME_CRASH_RUNS ?? 20);
const RANDOM_KILLS = Number(process.env.AETHER_RESUME_CRASH_RANDOM ?? 200);
const SEED = Number(process.env.AETHER_RESUME_CRASH_SEED ?? Math.floor(Math.random() * 2 ** 31));
const ONLY = process.env.AETHER_RESUME_CRASH_CUTS?.split(",").filter(Boolean);
const OUT = process.env.AETHER_RESUME_CRASH_OUT;
const WAIT_LOCK = process.env.AETHER_RESUME_CRASH_WAIT_LOCK === "1";
const FORWARD_EARLY = process.env.AETHER_RESUME_CRASH_FORWARD_EARLY === "1";

const SYNC_URL = /\/org\.matrix\.simplified_msc3575\/sync\b/;
const MARKER_TYPE = "org.aether.s4a.marker";
const COUNTER_TYPE = "org.aether.s4a.counter";
const TICK_TYPE = "org.aether.s4a.tick";
const CONN_ID = "aether-resume-v1";
const BLANK_PATH = "/__s4a_blank";
const PLAIN_ROOMS = 12;
const ENCRYPTED_ROOMS = 8;
// More than one page of the to-device extension (100), every few cycles.
const BIG_MARKERS = 120;

/** A short hash of a position, to tell positions apart in results without recording them. */
const tag = (pos: string | undefined): string =>
    pos === undefined ? "none" : createHash("sha256").update(pos).digest("hex").slice(0, 8);

/** A small seeded generator, so a run can be repeated with its seed. */
function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
}

/** One sliding sync request the app made, and what became of it. */
interface Exchange {
    n: number;
    /** Which page made it: each crash opens a new one. */
    page: number;
    pos?: string;
    since?: string;
    connId?: string;
    forwarded: boolean;
    status?: number;
    responsePos?: string;
    nextBatch?: string;
    markers: number[];
    fulfilled: boolean;
}

/** What becomes of a request: sent on, held back, or answered at once as an unknown position. */
type BeforeFetch = (exchange: Exchange) => Promise<"forward" | "hold" | "reject">;
type AfterFetch = (exchange: Exchange) => Promise<"fulfill" | "hold">;

/** What one crash cycle found. */
interface CycleResult {
    cut: Cut | "random";
    cycle: number;
    seed: number;
    /** The response number of the cut response, over the whole test. */
    generation: number;
    p0: string;
    p1: string;
    durable: "P0" | "P1" | string;
    /** The phases the target response passed before the crash, for random kills. */
    phases?: string[];
    delayMs?: number;
    proof?: Record<string, unknown>;
    markersSent: number;
    markersReplayed: number;
    /** Markers the server may or may not have been told of: a request acknowledging them was sent but not answered. */
    markersUncertain: number;
    /** Requests the crashed page sent after the crash was asked for, while it was still dying. */
    lateRequests: number;
    failures: string[];
}

/** A message the other user sent, with the text the app must decrypt it to. */
interface Sent {
    roomId: string;
    eventId: string;
    body: string;
    cycle: number;
}

/**
 * The other user, with its own client and crypto, in a browser context of its own so that crashing the app's page
 * leaves it running.
 */
async function startOtherUser(
    browser: Browser,
    homeserver: HomeserverInstance,
): Promise<{ bot: Bot; close: () => Promise<void> }> {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    await routeConfigJson(context, homeserver.baseUrl);
    const page = await context.newPage();
    await page.goto("/#/welcome");
    await page.waitForFunction(() => window.matrixcs !== undefined, undefined, { timeout: 60_000 });
    // A worker restarted after a failure numbers its bots from one again: the test's id keeps the name unused.
    const userIdPrefix = `crash_${test.info().testId.replace(/[^a-z0-9]/g, "")}_`;
    const bot = new Bot(page, homeserver, { displayName: "Crash sender", autoAcceptInvites: false, userIdPrefix });
    await bot.prepareClient();
    return { bot, close: () => context.close() };
}

/** Run `request` again after a pause each time the homeserver says too many were made. */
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

/** Drives the app through crash cycles and checks what each restart finds. */
class Harness {
    public page!: Page;
    private pageNumber = 0;
    /** Which page sent a request: one still dying from a crash sends after the next page was opened. */
    private readonly pageNumbers = new WeakMap<Page, number>();
    private cdp?: CDPSession;
    private readonly exchanges: Exchange[] = [];
    private readonly held: { route: Route; exchange: Exchange }[] = [];
    private beforeFetch?: BeforeFetch;
    private afterFetch?: AfterFetch;
    private requestWaiters: ((exchange: Exchange) => void)[] = [];
    private signals: ProbeSignal[] = [];
    private signalWaiters: ((signal: ProbeSignal) => void)[] = [];
    private tick = 0;
    private markerCount = 0;
    private botTxn = 0;
    public cycleNumber = 0;
    public readonly sent: Sent[] = [];
    public readonly results: CycleResult[] = [];
    public plainRooms: string[] = [];
    public encryptedRooms: string[] = [];
    private botUserId = "";
    private referenceToken = "";
    public readonly rng: () => number;
    /** The longest a random kill's answer took from reaching the page to being saved, once one was seen. */
    private commitMs?: number;
    public readonly appLog: string[] = [];

    public constructor(
        public readonly context: BrowserContext,
        firstPage: Page,
        private readonly credentials: Credentials,
        private readonly api: Api,
        public readonly bot: Bot,
        private readonly botCredentials: Credentials,
        private readonly homeserver: HomeserverInstance,
        seed: number,
    ) {
        this.page = firstPage;
        this.pageNumbers.set(firstPage, 0);
        this.rng = random(seed);
    }

    /** Route the app's sync requests through the harness, and listen to the probes. Before the app starts. */
    public async install(): Promise<void> {
        // The app's own account of sliding sync and resuming, for a failure's message.
        this.context.on("console", (message) => {
            const text = message.text();
            if (!/sliding ?sync|resum|checkpoint|fence/i.test(text)) return;
            this.appLog.push(`[page ${this.pageNumber}] ${message.type()}: ${text.slice(0, 300)}`);
            if (this.appLog.length > 200) this.appLog.shift();
        });
        await this.context.exposeBinding("__s4aSignal", (_source, json: string) => {
            const signal = JSON.parse(json) as ProbeSignal;
            this.signals.push(signal);
            const waiters = this.signalWaiters;
            this.signalWaiters = [];
            for (const waiter of waiters) waiter(signal);
        });
        await this.context.addInitScript(installProbes);
        await this.context.route(`**${BLANK_PATH}`, (route) =>
            route.fulfill({ contentType: "text/html", body: "<!doctype html><title>blank</title>" }),
        );
        await this.context.route(SYNC_URL, (route) => this.onSync(route));
        // A lost room key must show as a failure to decrypt, not be fetched again from the sender.
        await this.context.route(/\/sendToDevice\/m\.room_key_request\//, (route) => route.abort());
    }

    private async onSync(route: Route): Promise<void> {
        const request = route.request();
        const url = new URL(request.url());
        let body: { conn_id?: string; extensions?: { to_device?: { since?: string } } } | undefined;
        try {
            body = request.postDataJSON();
        } catch {
            body = undefined;
        }
        let page = this.pageNumber;
        try {
            page = this.pageNumbers.get(request.frame().page()) ?? page;
        } catch {
            // Not sent from a page's frame.
        }
        const exchange: Exchange = {
            n: this.exchanges.length,
            page,
            pos: url.searchParams.get("pos") ?? undefined,
            since: body?.extensions?.to_device?.since,
            connId: body?.conn_id,
            forwarded: false,
            markers: [],
            fulfilled: false,
        };
        this.exchanges.push(exchange);
        const waiters = this.requestWaiters;
        this.requestWaiters = [];
        for (const waiter of waiters) waiter(exchange);

        const decision = await (this.beforeFetch?.(exchange) ?? "forward");
        if (decision === "hold") {
            this.held.push({ route, exchange });
            return;
        }
        if (decision === "reject") {
            // As a server that forgot the connection answers: the position must never be sent again.
            exchange.status = 400;
            await route
                .fulfill({ status: 400, json: { errcode: "M_UNKNOWN_POS", error: "Unknown position" } })
                .catch(() => undefined);
            return;
        }
        await this.pass(route, exchange);
    }

    /** Send a request on to the server, and its answer back to the page unless `afterFetch` holds it. */
    private async pass(route: Route, exchange: Exchange): Promise<void> {
        exchange.forwarded = true;
        let response;
        try {
            response = await route.fetch({ timeout: 0 });
        } catch {
            await route.abort().catch(() => undefined);
            return;
        }
        exchange.status = response.status();
        try {
            const json = (await response.json()) as {
                pos?: string;
                extensions?: {
                    to_device?: { next_batch?: string; events?: { type: string; content: { n?: number } }[] };
                };
            };
            exchange.responsePos = json.pos;
            exchange.nextBatch = json.extensions?.to_device?.next_batch;
            exchange.markers = (json.extensions?.to_device?.events ?? [])
                .filter((event) => event.type === MARKER_TYPE && typeof event.content?.n === "number")
                .map((event) => event.content.n!);
        } catch {
            // Not JSON, such as an error page: passed on as it is.
        }
        if ((await (this.afterFetch?.(exchange) ?? "fulfill")) === "hold") {
            this.held.push({ route, exchange });
            return;
        }
        try {
            await route.fulfill({ response });
            exchange.fulfilled = true;
        } catch {
            // The page that asked is gone.
        }
    }

    /** The next sync request the app makes, or an error after `timeout`. */
    private nextRequest(match: (exchange: Exchange) => boolean, timeout = 30_000): Promise<Exchange> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("No matching sync request")), timeout);
            const listen = (exchange: Exchange): void => {
                if (match(exchange)) {
                    clearTimeout(timer);
                    resolve(exchange);
                } else {
                    this.requestWaiters.push(listen);
                }
            };
            this.requestWaiters.push(listen);
        });
    }

    private nextSignal(kind: ProbeSignal["kind"], timeout = 30_000): Promise<ProbeSignal> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`No ${kind} signal from the page`)), timeout);
            const listen = (signal: ProbeSignal): void => {
                if (signal.kind === kind) {
                    clearTimeout(timer);
                    resolve(signal);
                } else {
                    this.signalWaiters.push(listen);
                }
            };
            this.signalWaiters.push(listen);
        });
    }

    /** Seed the account: plain rooms of its own and encrypted rooms of the other user, with keys to this device. */
    public async seed(): Promise<void> {
        this.botUserId = this.botCredentials.userId;
        await inBatches(
            Array.from({ length: PLAIN_ROOMS }, (_, i) => i),
            6,
            async (i) => {
                this.plainRooms[i] = await this.api.createRoom({ name: `Crash plain ${i}`, preset: "private_chat" });
                await this.api.sendMessage(this.plainRooms[i], `Crash plain ${i} first`);
            },
        );
        await this.waitForDevice();
        for (let i = 0; i < ENCRYPTED_ROOMS; i++) {
            const roomId = await this.bot.evaluate(
                async (cli, name) =>
                    (
                        await cli.createRoom({
                            name,
                            preset: "private_chat" as never,
                            initial_state: [
                                {
                                    type: "m.room.encryption",
                                    state_key: "",
                                    content: { algorithm: "m.megolm.v1.aes-sha2" },
                                },
                            ],
                        })
                    ).room_id,
                `Crash secret ${i}`,
            );
            await whenAllowed(() => this.bot.inviteUser(roomId, this.credentials.userId));
            await this.api.joinRoom(roomId);
            await this.bot.evaluate(
                (cli, { roomId, userId }) =>
                    new Promise<void>((resolve) => {
                        const check = (): void => {
                            if (cli.getRoom(roomId)?.getMember(userId)?.membership === "join") resolve();
                            else setTimeout(check, 50);
                        };
                        check();
                    }),
                { roomId, userId: this.credentials.userId },
            );
            this.encryptedRooms.push(roomId);
            await this.sendEncrypted(roomId, `Crash secret ${i} first`, 0);
        }
        // A separate device of the same account, which reads the server afresh for each comparison.
        const login = await this.context.request.post(`${this.homeserver.baseUrl}/_matrix/client/v3/login`, {
            data: {
                type: "m.login.password",
                identifier: { type: "m.id.user", user: this.credentials.userId },
                password: this.credentials.password,
                device_id: "S4AREFERENCE",
            },
        });
        expect(login.ok(), "the reference device logs in").toBe(true);
        this.referenceToken = ((await login.json()) as { access_token: string }).access_token;
    }

    private async waitForDevice(): Promise<void> {
        await expect
            .poll(
                () =>
                    this.bot.evaluate(
                        async (cli, { userId, deviceId }) =>
                            (await cli.getCrypto()!.getUserDeviceInfo([userId], true)).get(userId)?.has(deviceId) ??
                            false,
                        { userId: this.credentials.userId, deviceId: this.credentials.deviceId },
                    ),
                { message: "the app's device is known to the other user", timeout: 60_000 },
            )
            .toBe(true);
    }

    /** The other user sends an encrypted message, sharing the room key with the app's device. */
    private async sendEncrypted(roomId: string, body: string, cycle: number, rotate = false): Promise<Sent> {
        const eventId = await this.bot.evaluate(
            async (cli, { roomId, body, rotate }) => {
                if (rotate) await cli.getCrypto()!.forceDiscardSession(roomId);
                return (await cli.sendMessage(roomId, { msgtype: "m.text" as MsgType.Text, body })).event_id;
            },
            { roomId, body, rotate },
        );
        const sent = { roomId, eventId, body, cycle };
        this.sent.push(sent);
        return sent;
    }

    private async botRequest(method: "PUT" | "POST", path: string, data: object): Promise<void> {
        const response = await this.context.request.fetch(`${this.homeserver.baseUrl}${path}`, {
            method,
            data,
            headers: { Authorization: `Bearer ${this.botCredentials.accessToken}` },
        });
        expect(response.ok(), `${method} ${path.split("/").slice(0, 5).join("/")}: ${response.status()}`).toBe(true);
    }

    /** Turn resuming on and restart once, gracefully, then wait for the first checkpoint. */
    public async enableResume(): Promise<void> {
        await this.page.evaluate(() => localStorage.setItem("mx_labs_feature_feature_sliding_sync_resume", "true"));
        await this.page.reload();
        await this.attach();
        await this.settle();
    }

    /** Wrap the new page's live connection and cache once the app has started them. */
    private async attach(): Promise<void> {
        await expect
            .poll(
                () =>
                    this.page.evaluate(
                        () => (window as unknown as { __s4a?: { attach(): boolean } }).__s4a?.attach() ?? false,
                    ),
                {
                    message: "the app's sliding sync connection and cache are up",
                    timeout: 60_000,
                },
            )
            .toBe(true);
    }

    private async durable(): Promise<Awaited<ReturnType<typeof readDurable>>> {
        return this.page.evaluate(readDurable, {
            userId: this.credentials.userId,
            deviceId: this.credentials.deviceId,
            roomIds: [...this.plainRooms, ...this.encryptedRooms],
        });
    }

    /**
     * Bring the app to rest with its next request held before it reaches the server: a change is made so that the
     * long poll under way returns, and the request that follows its commit carries the saved position P0. A request
     * whose position is not saved, such as while the first checkpoint is still being earned, is let go.
     */
    private async settle(): Promise<{ p0: string; request: Exchange }> {
        const deadline = Date.now() + 90_000;
        let last: Exchange | undefined;
        while (Date.now() < deadline) {
            const held = new Promise<Exchange>((resolve) => {
                this.beforeFetch = async (exchange) => {
                    if (exchange.page !== this.pageNumber || exchange.pos === undefined) return "forward";
                    this.beforeFetch = undefined;
                    resolve(exchange);
                    return "hold";
                };
            });
            await this.api.setAccountData(TICK_TYPE, { n: this.tick++ });
            const request = await Promise.race([
                held,
                new Promise<undefined>((resolve) => setTimeout(resolve, 10_000)),
            ]);
            if (!request) continue;
            last = request;
            // The request is sent only once the response before it is committed, so a saved position is on disk.
            let durable = await this.durable();
            for (let i = 0; i < 20 && durable.pos !== request.pos; i++) {
                await new Promise((resolve) => setTimeout(resolve, 100));
                durable = await this.durable();
            }
            if (durable.pos === request.pos) {
                this.beforeFetch = undefined;
                return { p0: request.pos!, request };
            }
            // Not a saved position yet: let it go and wait for the next.
            const index = this.held.findIndex((held) => held.exchange === request);
            if (index >= 0) void this.pass(this.held.splice(index, 1)[0].route, request);
        }
        this.beforeFetch = undefined;
        throw new Error(
            `The app never sent a request from a saved position (last: connection ${last?.connId}, ` +
                `position ${tag(last?.pos)})\n${this.appLog.slice(-40).join("\n")}`,
        );
    }

    /** Let the held request go to the server, with `afterFetch` deciding what becomes of its answer and later ones. */
    private async forwardHeld(request: Exchange, afterFetch: AfterFetch): Promise<void> {
        this.afterFetch = afterFetch;
        const index = this.held.findIndex((held) => held.exchange === request);
        expect(index, "the request is held").toBeGreaterThanOrEqual(0);
        const [{ route }] = this.held.splice(index, 1);
        await this.pass(route, request);
    }

    /** Change the account while the app's request is held: what P1 then carries. */
    private async stimulus(cycle: number): Promise<{ sent: Sent[]; markers: number[] }> {
        const sent: Sent[] = [];
        const first = Math.floor(this.rng() * this.encryptedRooms.length);
        const rooms = [this.encryptedRooms[first], this.encryptedRooms[(first + 1) % this.encryptedRooms.length]];
        for (const [k, roomId] of rooms.entries()) {
            // A new room key for every cycle: it arrives as a to-device message with the response under test.
            sent.push(await this.sendEncrypted(roomId, `Crash cycle ${cycle} secret ${k}`, cycle, true));
        }
        const plain = this.plainRooms[Math.floor(this.rng() * this.plainRooms.length)];
        await this.api.sendMessage(plain, `Crash cycle ${cycle} plain`);
        await this.botRequest(
            "POST",
            `/_matrix/client/v3/rooms/${encodeURIComponent(sent[0].roomId)}/receipt/m.read/${encodeURIComponent(sent[0].eventId)}`,
            {},
        );
        await this.api.setAccountData(COUNTER_TYPE, { n: cycle });
        const count = cycle % 5 === 4 ? BIG_MARKERS : 3;
        const markers: number[] = [];
        for (let i = 0; i < count; i++) {
            const n = this.markerCount++;
            markers.push(n);
            await this.botRequest("PUT", `/_matrix/client/v3/sendToDevice/${MARKER_TYPE}/s4a-${this.botTxn++}`, {
                messages: { [this.credentials.userId]: { [this.credentials.deviceId]: { n, cycle } } },
            });
        }
        return { sent, markers };
    }

    private async arm(arm: ProbeArm | undefined): Promise<void> {
        await this.page.evaluate((arm) => {
            const s4a = (window as unknown as { __s4a: { attach(): boolean; setArm(arm: unknown): void } }).__s4a;
            s4a.attach();
            s4a.setArm(arm);
        }, arm);
    }

    /** Crash the page through DevTools, and open a new one in the same browser context. */
    private async crash(): Promise<void> {
        const crashed = this.page.waitForEvent("crash", { timeout: 15_000 });
        this.cdp ??= await this.context.newCDPSession(this.page);
        // The command never answers: the page it was sent to is gone.
        void this.cdp.send("Page.crash").catch(() => undefined);
        await crashed;
        this.cdp = undefined;
        this.beforeFetch = undefined;
        this.afterFetch = undefined;
        for (const { route } of this.held.splice(0)) void route.abort().catch(() => undefined);
        await this.page.close().catch(() => undefined);
        this.pageNumber++;
        this.page = await this.context.newPage();
        this.pageNumbers.set(this.page, this.pageNumber);
        this.cdp = await this.context.newCDPSession(this.page);
    }

    /** Run one crash cycle at `cut`, or a random kill. */
    public async cycle(cut: Cut | "random"): Promise<CycleResult> {
        const cycle = ++this.cycleNumber;
        const failures: string[] = [];
        const { p0, request } = await this.settle();
        const { sent, markers } = await this.stimulus(cycle);
        const signalsBefore = this.signals.length;
        let proof: Record<string, unknown> | undefined;
        let p1: string | undefined;
        let successorForwarded = false;
        let delayMs: number | undefined;

        // A request from P1 is the successor that acknowledges P1. Before P1 is on disk, it must never be sent.
        const p1Cuts = P1_CUTS.has(cut as Cut);
        this.beforeFetch = async (exchange) => {
            if (exchange.page !== this.pageNumber || p1 === undefined || exchange.pos !== p1) return "forward";
            if (cut === "random") {
                successorForwarded = true;
                return "forward";
            }
            if (!p1Cuts) {
                failures.push(`the successor of P1 was sent while the page was held at cut ${cut}`);
                if (!FORWARD_EARLY) return "hold";
                successorForwarded = true;
                return "forward";
            }
            if (cut === "idb-complete") {
                const durable = await this.durable();
                proof = { durableAtSuccessor: tag(durable.pos) === tag(p1) ? "P1" : tag(durable.pos) };
                return "hold";
            }
            successorForwarded = true;
            return "forward";
        };
        const successorAnswered = Promise.withResolvers<void>();
        const fulfilled = Promise.withResolvers<void>();
        let fulfilledAt = 0;
        await this.forwardHeld(request, async (exchange) => {
            if (exchange === request) {
                p1 = exchange.responsePos;
                if (cut === "request-sent") {
                    proof = { status: exchange.status, markers: exchange.markers.length };
                    return "hold";
                }
                await this.arm({ cut: cut === "random" || p1Cuts ? undefined : cut, targetPos: p1!, phases: true });
                fulfilledAt = Date.now();
                fulfilled.resolve();
                return "fulfill";
            }
            if (exchange.pos === p1 && cut === "successor-processed") {
                proof = { successorStatus: exchange.status };
                successorAnswered.resolve();
                return "hold";
            }
            return "fulfill";
        });
        expect(p1, "the server answered the held request").toBeTruthy();
        const generation = request.n;

        if (cut === "random") {
            // Anywhere from the answer arriving to a little after it was saved and its successor sent, as measured
            // in earlier kills. Until one was saved, up to 1.5 s.
            const window = this.commitMs === undefined ? 1500 : Math.max(50, Math.ceil(this.commitMs * 1.25));
            delayMs = Math.floor(this.rng() * window);
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        } else if (cut === "idb-complete") {
            await this.nextRequest((exchange) => exchange.pos === p1 && exchange.page === this.pageNumber);
            await expect
                .poll(() => proof?.durableAtSuccessor, { message: "P1 is on disk at the successor" })
                .toBe("P1");
        } else if (cut === "successor-processed") {
            await successorAnswered.promise;
        } else if (cut !== "request-sent") {
            const signal = await this.nextSignal("cut");
            if (signal.name !== cut) {
                failures.push(
                    `missed the cut: the page stopped at ${signal.name} ${JSON.stringify(signal.info ?? {})}`,
                );
            }
            proof = signal.info;
            // Give an early successor the chance to show itself.
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        const phaseSignals = this.signals.slice(signalsBefore).filter((signal) => signal.kind === "phase");
        const phases = phaseSignals.map((signal) => signal.name);
        const saved = phaseSignals.find((signal) => signal.name === "idb-complete");
        if (cut === "random" && saved) {
            this.commitMs = Math.max(this.commitMs ?? 0, saved.at - fulfilledAt);
        }
        // The page runs on for a moment after the crash is asked for, and what it sends then reaches the server too.
        const crashedPage = this.pageNumber;
        const askedToCrash = this.exchanges.length;
        await this.crash();

        // What is on disk, before the app starts.
        await this.page.goto(BLANK_PATH);
        const durable = await this.durable();
        const which = durable.pos === p0 ? "P0" : durable.pos === p1 ? "P1" : tag(durable.pos);
        if (cut === "random") {
            if (which !== "P0" && which !== "P1") failures.push(`saved position is neither P0 nor P1: ${which}`);
        } else if (which !== (p1Cuts ? "P1" : "P0")) {
            failures.push(`saved position is ${which}, expected ${p1Cuts ? "P1" : "P0"}`);
        }
        if (!durable.nonce) failures.push("the session nonce is gone");
        // Only a complete P0 or P1: the cut response's events are saved exactly when its position is.
        for (const message of sent) {
            const saved = durable.timelines[message.roomId]?.includes(message.eventId) ?? false;
            if (which === "P1" && !saved) failures.push(`P1 saved without its event in ${message.roomId}`);
            if (which === "P0" && saved) failures.push(`P0 saved alongside P1's event in ${message.roomId}`);
        }
        if (!WAIT_LOCK) {
            // The crashed page never cleared its session lock ping; the next start would wait 15 s for it to go stale.
            await this.page.evaluate(() => localStorage.removeItem("react_sdk_session_lock_ping"));
        }

        // The next start.
        const first = this.nextRequest((exchange) => exchange.page === this.pageNumber, 60_000);
        await this.page.goto("/");
        const firstRequest = await first;
        if (firstRequest.pos !== durable.pos) {
            failures.push(`first request sent ${tag(firstRequest.pos)}, saved ${tag(durable.pos)}`);
        }
        if (firstRequest.since !== undefined) failures.push("first request echoed a to-device cursor");
        if (firstRequest.connId !== CONN_ID) failures.push(`first request used connection ${firstRequest.connId}`);
        await this.attach();

        // Markers the server must deliver again: those of this cycle it was not told were received. A request that
        // told it and has no answer yet may have been cut off before the server read it: its markers may come either
        // way.
        const crashed = this.exchanges.filter((exchange) => exchange.page === crashedPage);
        const acked = new Set<number>();
        const maybeAcked = new Set<number>();
        for (const exchange of crashed) {
            if (!exchange.forwarded || exchange.since === undefined) continue;
            const answered = crashed.find((other) => other.fulfilled && other.nextBatch === exchange.since);
            if (!answered) continue;
            const into = exchange.status === undefined ? maybeAcked : acked;
            for (const other of crashed)
                if (other.fulfilled && other.n <= answered.n) other.markers.forEach((n) => into.add(n));
        }
        // The server was told P1 arrived, even by the dying page: the disk must hold it.
        const successorSent =
            successorForwarded || crashed.some((exchange) => exchange.pos === p1 && exchange.forwarded);
        if (successorSent && which !== "P1") failures.push(`P1 acknowledged to the server, but ${which} saved`);
        if (cut === "successor-processed" && !successorForwarded)
            failures.push("the successor never reached the server");
        const expectedReplay = markers.filter((n) => !acked.has(n) && !maybeAcked.has(n));
        const uncertain = markers.filter((n) => !acked.has(n) && maybeAcked.has(n));
        await this.converge(cycle, sent, expectedReplay, uncertain, failures);

        const result: CycleResult = {
            cut,
            cycle,
            seed: SEED,
            generation,
            p0: tag(p0),
            p1: tag(p1),
            durable: which,
            phases: cut === "random" ? phases : undefined,
            delayMs,
            proof,
            markersSent: markers.length,
            markersReplayed: expectedReplay.length,
            markersUncertain: uncertain.length,
            lateRequests: crashed.filter((exchange) => exchange.n >= askedToCrash).length,
            failures,
        };
        this.results.push(result);
        if (OUT) appendFileSync(OUT, JSON.stringify(result) + "\n");
        const reached = cut === "random" && phases.length ? ` after ${phases.at(-1)}` : "";
        const outcome = failures.length ? ` FAILED: ${failures.join("; ")}` : " ok";
        console.log(`cycle ${cycle} ${cut}: ${which}${reached}${outcome}`);
        return result;
    }

    /**
     * Wait for the restarted app to catch up, then compare it with what was sent and with the server: every message
     * decrypted to its text, the markers the server had to deliver again delivered exactly, the account data and the
     * receipt current, and each changed room's newest events as a separate device reads them.
     */
    private async converge(
        cycle: number,
        sent: Sent[],
        expectedReplay: number[],
        uncertain: number[],
        failures: string[],
    ): Promise<void> {
        const page = this.pageNumber;
        const replayed = (): number[] =>
            this.exchanges
                .filter((exchange) => exchange.page === page && exchange.fulfilled)
                .flatMap((exchange) => exchange.markers);
        const deadline = Date.now() + 60_000;
        let state: { missing: string[]; undecryptable: string[]; counter?: number } | undefined;
        for (;;) {
            state = await this.page.evaluate(
                ({ sent, encrypted, counterType }) => {
                    const cli = window.mxMatrixClientPeg.get();
                    const missing: string[] = [];
                    const undecryptable: string[] = [];
                    if (!cli) return { missing: ["client"], undecryptable };
                    for (const message of sent) {
                        const event = cli.getRoom(message.roomId)?.findEventById(message.eventId);
                        if (!event || event.isBeingDecrypted()) missing.push(message.eventId);
                        else if (event.isDecryptionFailure() || event.getContent().body !== message.body) {
                            undecryptable.push(message.eventId);
                        }
                    }
                    // Nothing loaded in the encrypted rooms may fail to decrypt, the saved events included.
                    for (const roomId of encrypted) {
                        for (const event of cli.getRoom(roomId)?.getLiveTimeline().getEvents() ?? []) {
                            if (event.isDecryptionFailure()) undecryptable.push(event.getId()!);
                        }
                    }
                    const counter = cli.getAccountData(counterType as never)?.getContent()?.n as number | undefined;
                    return { missing, undecryptable, counter };
                },
                { sent, encrypted: this.encryptedRooms, counterType: COUNTER_TYPE },
            );
            const delivered = new Set(replayed());
            const done =
                state.missing.length === 0 &&
                state.undecryptable.length === 0 &&
                state.counter === cycle &&
                expectedReplay.every((n) => delivered.has(n));
            if (done || Date.now() > deadline) break;
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (state.missing.length) failures.push(`messages never arrived: ${state.missing.length}`);
        if (state.undecryptable.length) failures.push(`messages not decrypted: ${state.undecryptable.length}`);
        if (state.counter !== cycle) failures.push(`account data is ${state.counter}, expected ${cycle}`);
        const delivered = replayed();
        const wanted = new Set([...expectedReplay, ...uncertain]);
        const unexpected = delivered.filter((n) => !wanted.has(n));
        const lost = expectedReplay.filter((n) => !delivered.includes(n));
        const twice = delivered.filter((n, i) => delivered.indexOf(n) !== i);
        if (lost.length) failures.push(`to-device markers lost: ${lost.length}`);
        if (unexpected.length)
            failures.push(`to-device markers delivered again after acknowledgement: ${unexpected.length}`);
        if (twice.length) failures.push(`to-device markers delivered twice after the restart: ${twice.length}`);

        // The other user's receipt, and each changed room's newest events against a fresh read of the server.
        const receipt = await this.page.evaluate(
            ({ roomId, userId }) =>
                window.mxMatrixClientPeg.get()?.getRoom(roomId)?.getReadReceiptForUserId(userId)?.eventId,
            { roomId: sent[0].roomId, userId: this.botUserId },
        );
        if (receipt !== sent[0].eventId) failures.push("the other user's read receipt is not current");
        for (const roomId of new Set(sent.map((message) => message.roomId))) {
            const response = await this.context.request.get(
                `${this.homeserver.baseUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?dir=b&limit=10`,
                { headers: { Authorization: `Bearer ${this.referenceToken}` } },
            );
            const server = ((await response.json()) as { chunk: { event_id: string }[] }).chunk
                .map((event) => event.event_id)
                .reverse();
            const app = await this.page.evaluate(
                (roomId) =>
                    (window.mxMatrixClientPeg.get()?.getRoom(roomId)?.getLiveTimeline().getEvents() ?? [])
                        .map((event) => event.getId() ?? "")
                        .filter((id) => id.startsWith("$")),
                roomId,
            );
            if (new Set(app).size !== app.length) failures.push(`duplicate events in ${roomId}`);
            const tail = app.slice(-server.length);
            if (tail.join() !== server.join()) failures.push(`newest events in ${roomId} differ from the server's`);
        }
    }

    /**
     * A saved room whose restore never settles, named by the first resumed response. The response must be given up
     * unacknowledged once the restore stalls, and the app start again. Returns what went wrong.
     */
    public async hungRestore(stallMs: number): Promise<string[]> {
        const failures: string[] = [];
        const { p0 } = await this.settle();
        await this.crash();
        const roomId = this.encryptedRooms[0];
        // While the app is down, the room changes: the first resumed response carries it.
        await this.sendEncrypted(roomId, "Crash hung restore", ++this.cycleNumber, true);
        await this.page.goto(BLANK_PATH);
        await this.page.evaluate((roomId) => {
            localStorage.removeItem("react_sdk_session_lock_ping");
            localStorage.setItem("s4a_hang_restore", roomId);
        }, roomId);
        const hung = this.nextSignal("cut", 60_000);
        const first = this.nextRequest((exchange) => exchange.page === this.pageNumber, 60_000);
        await this.page.goto("/");
        const resumed = await first;
        if (resumed.pos !== p0) failures.push(`first request sent ${tag(resumed.pos)}, saved ${tag(p0)}`);
        const signal = await hung;
        if (signal.name !== "restore-hung") failures.push(`the restore was not held: ${signal.name}`);
        // Given up: the connection starts again without the position, and nothing acknowledged the answer before.
        const fresh = await this.nextRequest(
            (exchange) => exchange.page === this.pageNumber && exchange.pos === undefined,
            stallMs + 30_000,
        ).catch(() => undefined);
        if (!fresh) failures.push(`still waiting on the restore ${Math.round((stallMs + 30_000) / 1000)} s later`);
        const acknowledged = this.exchanges.some(
            (exchange) => exchange.page === this.pageNumber && exchange.pos === resumed.responsePos,
        );
        if (acknowledged) failures.push("the answer was acknowledged while a saved room never finished restoring");
        return failures;
    }

    /**
     * The server rejects the resumed position. The app must fence it and start afresh, and never send that position
     * again, even when it is killed before the fresh connection has saved anything. Returns what went wrong.
     */
    public async rejectedPosition(): Promise<string[]> {
        const failures: string[] = [];
        const { p0 } = await this.settle();
        await this.crash();
        let reloaded = false;
        this.beforeFetch = async (exchange) => {
            if (exchange.page !== this.pageNumber) return "forward";
            if (exchange.pos === p0) return "reject";
            // The fresh start after the fence: killed before its answer, so it saves nothing.
            if (exchange.pos === undefined && reloaded) return "hold";
            return "forward";
        };
        await this.page.goto(BLANK_PATH);
        await this.page.evaluate(() => localStorage.removeItem("react_sdk_session_lock_ping"));
        const rejected = this.nextRequest(
            (exchange) => exchange.page === this.pageNumber && exchange.pos === p0,
            60_000,
        );
        await this.page.goto("/");
        await rejected;
        // The app reloads to start afresh once the position is fenced.
        await this.page.waitForEvent("load", { timeout: 60_000 });
        reloaded = true;
        const fresh = await this.nextRequest(
            (exchange) => exchange.page === this.pageNumber && exchange.pos === undefined,
            60_000,
        ).catch(() => undefined);
        if (!fresh) failures.push("the app did not start afresh after the position was rejected");
        await this.crash();

        await this.page.goto(BLANK_PATH);
        const durable = await this.durable();
        if (durable.pos === p0) failures.push("the rejected position is still saved");
        await this.page.evaluate(() => localStorage.removeItem("react_sdk_session_lock_ping"));
        // Rejected again if sent again, so the app does not quietly carry on from it.
        this.beforeFetch = async (exchange) => (exchange.pos === p0 ? "reject" : "forward");
        const first = this.nextRequest((exchange) => exchange.page === this.pageNumber, 60_000);
        await this.page.goto("/");
        if ((await first).pos === p0) failures.push("the next start sent the rejected position again");
        await this.attach();
        this.beforeFetch = undefined;
        return failures;
    }

    /** Restart with no connection to the server, and decrypt what was saved with the crypto store alone. */
    public async offlineCheck(): Promise<string[]> {
        const failures: string[] = [];
        await this.settle();
        await this.crash();
        const offline = (route: Route): Promise<void> => route.abort();
        await this.context.route(/\/(sendToDevice|room_keys|keys\/query|keys\/claim)\b/, offline);
        this.beforeFetch = async () => "hold";
        await this.page.goto(BLANK_PATH);
        // The messages to decrypt are the sent ones the saved timelines hold, read from disk before the app starts.
        // Saved timelines keep a room's newest events only, so an older message may rightly be gone.
        const durable = await this.durable();
        const expected = this.sent.filter((message) => durable.timelines[message.roomId]?.includes(message.eventId));
        if (expected.length === 0) failures.push("no sent encrypted message is in the saved timelines");
        await this.page.evaluate(() => localStorage.removeItem("react_sdk_session_lock_ping"));
        await this.page.goto("/");
        await expect
            .poll(
                () =>
                    this.page.evaluate(async (expected) => {
                        const cli = window.mxMatrixClientPeg.get();
                        if (!cli) return "no client";
                        for (const message of expected) {
                            // Every saved message must come back from the saved data alone, and decrypt.
                            const event = cli.getRoom(message.roomId)?.findEventById(message.eventId);
                            if (!event) return `not restored: ${message.eventId}`;
                            // The app decrypts only the events it needs, such as a room's newest: ask for the rest.
                            await cli.decryptEventIfNeeded(event);
                            if (event.isBeingDecrypted()) return "decrypting";
                            if (event.isDecryptionFailure() || event.getContent().body !== message.body) {
                                return `not decrypted: ${message.eventId}`;
                            }
                        }
                        return "ok";
                    }, expected),
                { message: "saved messages decrypt offline", timeout: 60_000 },
            )
            .toBe("ok")
            .catch((error: Error) => failures.push(error.message.split("\n")[0]));
        await this.context.unroute(/\/(sendToDevice|room_keys|keys\/query|keys\/claim)\b/, offline);
        this.beforeFetch = undefined;
        // Back online: crash once more and start normally.
        await this.crash();
        await this.page.goto(BLANK_PATH);
        await this.page.evaluate(() => localStorage.removeItem("react_sdk_session_lock_ping"));
        await this.page.goto("/");
        await this.attach();
        return failures;
    }
}

const test = base.extend<{ harness: Harness }>({
    harness: [
        async ({ browser, context, page, user, homeserver, request }, use) => {
            const { bot, close } = await startOtherUser(browser, homeserver);
            await bot.prepareClient();
            const harness = new Harness(
                context,
                page,
                user,
                new Api(request, user),
                bot,
                bot.credentials as Credentials,
                homeserver,
                SEED,
            );
            await harness.install();
            await harness.seed();
            await harness.enableResume();
            await use(harness);
            await close();
        },
        // Seeding the account and its encrypted rooms takes a while.
        { timeout: 300_000 },
    ],
});

const cuts: (Cut | "random")[] = [...CUTS, "random"];
// Saved rooms may make no restore progress for this long before the first resumed response is given up.
const RESTORE_STALL_MS = 60_000;

// Each crash leaves a page behind: video and traces of hundreds of pages are of no use.
test.use({ video: "off", trace: "off" });

test.describe("resumable sliding sync crashes", () => {
    test.skip(!enabled, "Set AETHER_RESUME_CRASH=1 to run the crash tests");
    test.skip(enabled && !externalSynapse, "Set AETHER_EXTERNAL_SYNAPSE: the crash tests never start containers");
    test.use({
        displayName: "Crash",
        config: { features: { feature_simplified_sliding_sync: true } },
    });

    // Only the cuts asked for are declared: a skipped test would still seed an account for nothing.
    for (const cut of cuts.filter((cut) => !ONLY || ONLY.includes(cut))) {
        test(
            cut === "random" ? `survives ${RANDOM_KILLS} random kills` : `survives a crash at ${cut}`,
            async ({ harness }) => {
                const runs = cut === "random" ? RANDOM_KILLS : RUNS;
                test.setTimeout(120_000 + runs * 60_000);
                console.log(`seed ${SEED}, ${runs} crashes at ${cut}`);
                for (let i = 0; i < runs; i++) await harness.cycle(cut);
                const offline = await harness.offlineCheck();
                const failed = harness.results.filter((result) => result.failures.length > 0);
                test.info().annotations.push({
                    type: "crashes",
                    description: `${cut}: ${harness.results.length - failed.length}/${harness.results.length} passed, seed ${SEED}`,
                });
                expect(failed.map((result) => `cycle ${result.cycle}: ${result.failures.join("; ")}`)).toEqual([]);
                expect(offline).toEqual([]);
            },
        );
    }

    if (!ONLY || ONLY.includes("rejected-position")) {
        test("never sends a position the server rejected again, even if killed before saving afresh", async ({
            harness,
        }) => {
            test.setTimeout(120_000 + RUNS * 60_000);
            const failures: string[] = [];
            for (let run = 1; run <= RUNS; run++) {
                const found = await harness.rejectedPosition();
                console.log(`rejected-position ${run}: ${found.length ? `FAILED: ${found.join("; ")}` : "ok"}`);
                if (OUT)
                    appendFileSync(
                        OUT,
                        JSON.stringify({ cut: "rejected-position", run, seed: SEED, failures: found }) + "\n",
                    );
                failures.push(...found.map((failure) => `run ${run}: ${failure}`));
                // A build that resent a rejected position cannot be brought back to a saved one for the next run.
                if (found.length) break;
            }
            expect(failures).toEqual([]);
        });
    }

    if (!ONLY || ONLY.includes("hung-restore")) {
        test("gives up a resumed answer whose saved room never finishes restoring", async ({ harness }) => {
            test.setTimeout(240_000);
            expect(await harness.hungRestore(RESTORE_STALL_MS)).toEqual([]);
        });
    }
});
