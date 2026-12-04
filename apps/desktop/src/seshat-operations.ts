/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { promises as afs } from "node:fs";
import path from "node:path";

import type {
    Seshat as SeshatType,
    SeshatRecovery as SeshatRecoveryType,
    ReindexError as ReindexErrorType,
} from "@matrix-org/seshat";
import { initEventIndex } from "./seshat-index.js";

/** What the search index process is asked to do: one of the renderer's `seshat` calls. */
export interface SeshatRequest {
    id: number;
    name: string;
    args: unknown[];
    /** Where the index lives, which depends on the profile the main process resolved. */
    eventStorePath: string;
    /** The index passphrase, read by the main process from its secret store, for `initEventIndex`. */
    passphrase?: string;
}

/** The answer to a {@link SeshatRequest}, as the renderer expects it in `seshatReply`. */
export interface SeshatResponse {
    id: number;
    reply?: unknown;
    error?: { message: string };
}

/** The parts of the native module the index uses. */
export interface SeshatModule {
    Seshat: typeof SeshatType;
    SeshatRecovery: typeof SeshatRecoveryType;
    ReindexError: typeof ReindexErrorType;
}

/** Remove the files of an index, leaving its folder. */
export async function deleteContents(p: string): Promise<void> {
    try {
        for (const entry of await afs.readdir(p)) {
            const curPath = path.join(p, entry);
            try {
                await afs.unlink(curPath);
            } catch (e) {
                console.log("Error deleting a file in EventStore directory", e);
            }
        }
    } catch (e) {
        console.log("Error reading the files in EventStore directory", e);
    }
}

/**
 * The search index's operations, run in the search index process. Opening the index and adding events run inside
 * the native module without yielding, so they are kept off the main process, which draws the window.
 */
export class SeshatOperations {
    private eventIndex: SeshatType | null = null;
    private module?: Promise<SeshatModule | null>;

    /**
     * @param loadModule - loads the native module, or gives null when it is not installed
     */
    public constructor(private readonly loadModule: () => Promise<SeshatModule | null>) {}

    /** Run a request, answering with its result or the error it failed with. */
    public async handle(request: SeshatRequest): Promise<SeshatResponse> {
        try {
            return { id: request.id, reply: await this.run(request) };
        } catch (e) {
            return { id: request.id, error: { message: e instanceof Error ? e.message : String(e) } };
        }
    }

    private seshat(): Promise<SeshatModule | null> {
        this.module ??= this.loadModule().catch((e) => {
            console.warn("Seshat unexpected error:", e);
            return null;
        });
        return this.module;
    }

    private async run({ name, args, eventStorePath, passphrase }: SeshatRequest): Promise<unknown> {
        const index = this.eventIndex;
        switch (name) {
            case "supportsEventIndexing":
                return (await this.seshat()) !== null;

            case "initEventIndex": {
                if (!passphrase) throw new Error("Missing event index passphrase");
                if (index !== null) return undefined;
                const seshat = await this.seshat();
                if (!seshat) throw new Error("Seshat isn't installed");
                const result = await initEventIndex(eventStorePath, passphrase, args[2] as string | undefined, {
                    mkdir: afs.mkdir,
                    deleteContents,
                    createSeshat: (indexPath, config) => new seshat.Seshat(indexPath, config),
                    createSeshatRecovery: (indexPath, config) => new seshat.SeshatRecovery(indexPath, config),
                    isReindexError: (error) => error instanceof seshat.ReindexError,
                });
                this.eventIndex = result.eventIndex;
                // Tell element-web to force re-adding initial checkpoints.
                return result.wasRecreated ? { wasRecreated: true } : undefined;
            }

            case "closeEventIndex":
                if (index === null) return undefined;
                this.eventIndex = null;
                await index.shutdown();
                return undefined;

            case "deleteEventIndex":
                await deleteContents(eventStorePath);
                return undefined;

            case "isEventIndexEmpty":
                return index === null ? true : await index.isEmpty();

            case "isRoomIndexed":
                return index === null ? false : await index.isRoomIndexed(args[0] as string);

            case "addEventToIndex":
                index?.addEvent(args[0] as never, args[1] as never);
                return undefined;

            case "deleteEvent":
                return await index?.deleteEvent(args[0] as string);

            case "commitLiveEvents":
                return await index?.commit();

            case "searchEventIndex":
                return await index?.search(args[0] as never);

            case "addHistoricEvents":
                return index === null
                    ? false
                    : await index.addHistoricEvents(args[0] as never, args[1] as never, args[2] as never);

            case "getStats":
                return index === null ? 0 : await index.getStats();

            case "removeCrawlerCheckpoint":
                return index === null ? false : await index.removeCrawlerCheckpoint(args[0] as never);

            case "addCrawlerCheckpoint":
                return index === null ? false : await index.addCrawlerCheckpoint(args[0] as never);

            case "loadFileEvents":
                return index === null ? [] : await index.loadFileEvents(args[0] as never);

            case "loadCheckpoints":
                if (index === null) return [];
                try {
                    return await index.loadCheckpoints();
                } catch {
                    return [];
                }

            case "setUserVersion":
                if (index !== null) await index.setUserVersion(args[0] as number);
                return undefined;

            case "getUserVersion":
                return index === null ? 0 : await index.getUserVersion();

            default:
                throw new Error("Unknown IPC Call: " + name);
        }
    }
}
