/*
Copyright 2022-2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { app, ipcMain, utilityProcess } from "electron";
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { accountSecretKey, isAppSender } from "./app-frame.js";
import { randomArray } from "./utils.js";
import Store from "./store.js";
import type { SeshatRequest, SeshatResponse } from "./seshat-operations.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const passphrasesInFlight = new Map<string, Promise<string>>();

/** Loads the index key, propagating keychain failures to the caller. */
export async function getOrCreatePassphrase(
    store: Pick<Store, "getSecret" | "setSecret">,
    key: string,
    removeOldIndex?: () => Promise<void>,
): Promise<string> {
    const inFlight = passphrasesInFlight.get(key);
    if (inFlight) return inFlight;
    const load = (async () => {
        const storedPassphrase = await store.getSecret(key);
        if (storedPassphrase) return storedPassphrase;
        const passphrase = await randomArray(32);
        // An index with no stored key cannot be opened with the new key. Older releases could have
        // created it with a public key, so remove that cache before writing its replacement.
        await removeOldIndex?.();
        await store.setSecret(key, passphrase);
        return passphrase;
    })();
    passphrasesInFlight.set(key, load);
    try {
        return await load;
    } finally {
        passphrasesInFlight.delete(key);
    }
}

/** The part of Electron's UtilityProcess the index uses, so tests can stand in for it. */
export interface SeshatChild {
    postMessage(message: SeshatRequest): void;
    on(event: "spawn", listener: () => void): unknown;
    on(event: "message", listener: (message: SeshatResponse) => void): unknown;
    on(event: "exit", listener: (code: number) => void): unknown;
}

/**
 * The search index process, started on first use. Opening the index (deriving its key and reading the database) and
 * adding events run inside the native module without yielding, for about half a second on a fast computer and several
 * seconds on a slow or busy one; in the main process that froze the whole window. A request outstanding when the
 * process stops is answered with an error, and the next request starts a new one.
 */
export class SeshatProcess {
    private child?: { process: SeshatChild; spawned: Promise<void> };
    private nextId = 0;
    private readonly pending = new Map<number, (response: SeshatResponse) => void>();

    /**
     * @param fork - starts the search index process
     */
    public constructor(private readonly fork: () => SeshatChild) {}

    /** Send a request to the search index process and wait for its answer. */
    public async request(request: Omit<SeshatRequest, "id">): Promise<Omit<SeshatResponse, "id">> {
        const child = (this.child ??= this.start());
        const id = ++this.nextId;
        const answered = new Promise<SeshatResponse>((resolve) => this.pending.set(id, resolve));
        await child.spawned;
        // It may have stopped while starting; the request was then answered already.
        if (this.pending.has(id)) child.process.postMessage({ ...request, id });
        const { id: _id, ...response } = await answered;
        return response;
    }

    private start(): { process: SeshatChild; spawned: Promise<void> } {
        const child = this.fork();
        const spawned = new Promise<void>((resolve) => {
            child.on("spawn", resolve);
            child.on("exit", () => resolve());
        });
        child.on("message", (response) => {
            const answer = this.pending.get(response.id);
            this.pending.delete(response.id);
            answer?.(response);
        });
        child.on("exit", (code) => {
            console.warn(`The search index process stopped (code ${code})`);
            if (this.child?.process === child) this.child = undefined;
            for (const [id, answer] of this.pending) {
                answer({ id, error: { message: `The search index process stopped (code ${code})` } });
            }
            this.pending.clear();
        });
        return { process: child, spawned };
    }
}

const seshatProcess = new SeshatProcess(() =>
    utilityProcess.fork(path.join(__dirname, "seshat-host.js"), [], { serviceName: "Aether search index" }),
);

ipcMain.on("seshat", async function (event, payload): Promise<void> {
    const store = Store.instance;
    if (!isAppSender(event) || !store) return;

    // We do this here to ensure we get the path after --profile has been resolved
    const eventStorePath = path.join(app.getPath("userData"), "EventStore");
    const args = payload.args || [];
    // The secret store stays in the main process; the index only needs the passphrase it holds.
    try {
        const passphrase =
            payload.name === "initEventIndex"
                ? await getOrCreatePassphrase(store, `seshat|${accountSecretKey(args[0], args[1])}`, () =>
                      rm(eventStorePath, { recursive: true, force: true }),
                  )
                : undefined;
        if (!isAppSender(event)) return;
        const response = await seshatProcess.request({ name: payload.name, args, eventStorePath, passphrase });
        if (isAppSender(event)) event.reply("seshatReply", { id: payload.id, ...response });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isAppSender(event)) event.reply("seshatReply", { id: payload.id, error: { message } });
    }
});
