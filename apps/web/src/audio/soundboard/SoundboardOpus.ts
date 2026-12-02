/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import encoderPath from "opus-recorder/dist/encoderWorker.min.js";

/** Sample rate the soundboard encodes at; Opus always decodes at 48 kHz. */
export const SOUNDBOARD_OPUS_RATE = 48_000;
/** Samples in one 20 ms Opus frame. Inputs that are whole frames need no padding, so the duration stays exact. */
export const SOUNDBOARD_OPUS_FRAME = 960;
/** 64 kbit/s mono keeps a 30 second sound near 240 KB, well inside the library size limit. */
const BIT_RATE = 64_000;
/** The opus-recorder encoder writes this fixed pre-skip into the Ogg header, so players drop that many samples. */
const PRE_SKIP = 3840;
const CHUNK = SOUNDBOARD_OPUS_FRAME * 5;
const TIMEOUT_MS = 30_000;

/** Encode mono 48 kHz samples as Ogg Opus in the voice message encoder worker. */
export function encodeSoundboardOpus(samples: Float32Array): Promise<Uint8Array<ArrayBuffer>> {
    return new Promise((resolve, reject) => {
        const worker = new Worker(encoderPath);
        const pages: Uint8Array[] = [];
        const finish = (error?: Error): void => {
            clearTimeout(timeout);
            worker.terminate();
            if (error) return reject(error);
            const output = new Uint8Array(pages.reduce((total, page) => total + page.byteLength, 0));
            pages.reduce((offset, page) => {
                output.set(page, offset);
                return offset + page.byteLength;
            }, 0);
            resolve(output);
        };
        const timeout = setTimeout(() => finish(new Error("encode timeout")), TIMEOUT_MS);
        worker.onmessage = ({ data }: MessageEvent<{ message: string; page?: Uint8Array }>): void => {
            if (data.message === "page" && data.page) pages.push(data.page);
            else if (data.message === "done") finish();
        };
        worker.onerror = (): void => finish(new Error("encode"));
        worker.postMessage({
            command: "init",
            encoderApplication: 2049, // full band audio rather than voice
            encoderBitRate: BIT_RATE,
            encoderComplexity: 10,
            encoderSampleRate: SOUNDBOARD_OPUS_RATE,
            originalSampleRate: SOUNDBOARD_OPUS_RATE,
            numberOfChannels: 1,
        });
        worker.postMessage({ command: "getHeaderPages" });
        // Lead with the silence players skip, so the start of the selection is not cut off.
        const input = new Float32Array(PRE_SKIP + samples.length);
        input.set(samples, PRE_SKIP);
        for (let offset = 0; offset < input.length; offset += CHUNK) {
            const buffer = input.slice(offset, offset + CHUNK);
            worker.postMessage({ command: "encode", buffers: [buffer] }, [buffer.buffer]);
        }
        worker.postMessage({ command: "done" });
    });
}
