/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";

import { encodeSoundboardOpus } from "./SoundboardOpus";

vi.mock("opus-recorder/dist/encoderWorker.min.js", () => ({ default: "encoder.js" }));

type Message = { command: string; buffers?: Float32Array[]; [key: string]: unknown };

/** Stands in for the opus-recorder worker: answers each command the way the real worker does. */
function stubWorker(respond: (worker: FakeWorker, message: Message) => void): FakeWorker[] {
    const workers: FakeWorker[] = [];
    vi.stubGlobal(
        "Worker",
        class extends FakeWorker {
            public constructor(path: string) {
                super(respond);
                this.path = path;
                workers.push(this);
            }
        },
    );
    return workers;
}

class FakeWorker {
    public onmessage: ((event: MessageEvent) => void) | null = null;
    public onerror: (() => void) | null = null;
    public messages: Message[] = [];
    public path = "";
    public terminate = vi.fn();
    public constructor(private readonly respond: (worker: FakeWorker, message: Message) => void) {}
    public postMessage(message: Message): void {
        this.messages.push(message);
        this.respond(this, message);
    }
    public emit(data: unknown): void {
        this.onmessage?.({ data } as MessageEvent);
    }
}

describe("encodeSoundboardOpus", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("encodes mono full band audio after the skipped lead-in and joins the Ogg pages", async () => {
        const workers = stubWorker((worker, message) => {
            if (message.command === "getHeaderPages") worker.emit({ message: "page", page: new Uint8Array([1, 2]) });
            if (message.command === "encode") worker.emit({ message: "page", page: new Uint8Array([3]) });
            if (message.command === "done") worker.emit({ message: "done" });
        });
        const samples = Float32Array.from({ length: 960 * 3 }, () => 0.5);
        const output = await encodeSoundboardOpus(samples);
        const [worker] = workers;
        expect(worker.path).toBe("encoder.js");
        expect(worker.messages[0]).toMatchObject({
            command: "init",
            encoderApplication: 2049,
            encoderBitRate: 64_000,
            encoderSampleRate: 48_000,
            originalSampleRate: 48_000,
            numberOfChannels: 1,
        });
        const encoded = worker.messages.filter((message) => message.command === "encode");
        const input = encoded.flatMap((message) => [...message.buffers![0]]);
        // 3840 samples of silence that players drop, then exactly the selection.
        expect(input).toHaveLength(3840 + samples.length);
        expect(input.slice(0, 3840).every((sample) => sample === 0)).toBe(true);
        expect(input.slice(3840).every((sample) => sample === 0.5)).toBe(true);
        expect(worker.messages.at(-1)).toEqual({ command: "done" });
        expect(output).toEqual(new Uint8Array([1, 2, ...encoded.map(() => 3)]));
        expect(worker.terminate).toHaveBeenCalledOnce();
    });

    it("rejects and stops the worker when encoding fails or never finishes", async () => {
        const failing = stubWorker((worker, message) => {
            if (message.command === "done") worker.onerror?.();
        });
        await expect(encodeSoundboardOpus(new Float32Array(960))).rejects.toThrow("encode");
        expect(failing[0].terminate).toHaveBeenCalledOnce();

        vi.useFakeTimers();
        const stuck = stubWorker(() => {});
        const pending = encodeSoundboardOpus(new Float32Array(960));
        await Promise.all([expect(pending).rejects.toThrow("encode timeout"), vi.advanceTimersByTimeAsync(30_000)]);
        expect(stuck[0].terminate).toHaveBeenCalledOnce();
    });
});
