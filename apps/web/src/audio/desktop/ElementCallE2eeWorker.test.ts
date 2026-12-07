/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

/**
 * The LiveKit frame encryption worker that Element Call inlines as a string. It is read from the dependency patch,
 * so the test fails if the patched worker is dropped or a stale installed copy hides a regression.
 */
function patchedWorkerSource(): string {
    const patch = readFileSync(
        new URL("../../../../../patches/@element-hq__element-call-component.patch", import.meta.url),
        "utf8",
    );
    const line = patch
        .split("\n")
        .find((candidate) => candidate.startsWith("+") && candidate.includes("livekit-client.e2ee.worker"));
    if (!line) throw new Error("The dependency patch does not replace the frame encryption worker");
    const start = line.indexOf('"(function(){');
    const end = line.indexOf('.js.map"', start);
    if (start < 0 || end < 0) throw new Error("Cannot find the frame encryption worker string in the patch");
    return runInNewContext(line.slice(start, end + '.js.map"'.length)) as string;
}

interface FakeFrame {
    data: ArrayBuffer;
    type: "key" | "delta";
    timestamp: number;
    getMetadata(): { synchronizationSource: number; payloadType: number; mimeType: string };
}

interface WorkerMessage {
    kind: string;
    data?: unknown;
}

/** Runs one copy of the worker with its own message handler, as a browser would in a dedicated worker. */
function startWorker(source: string): {
    send(kind: string, data: unknown): Promise<void>;
    messages: WorkerMessage[];
} {
    const messages: WorkerMessage[] = [];
    const postMessage = (message: WorkerMessage): void => {
        messages.push(message);
    };
    // The worker assigns its handler to the global `onmessage`; the wrapper's own binding receives it instead. The
    // source ends in a source-map comment, so the return goes on its own line.
    const onmessage = new Function("postMessage", "self", `let onmessage;${source}\nreturn onmessage;`)(postMessage, {
        postMessage,
    }) as (event: { data: WorkerMessage }) => unknown;
    return {
        messages,
        send: async (kind, data) => {
            await onmessage({ data: { kind, data } });
        },
    };
}

const IDENTITY = "@sharer:example.org:DEVICE";
const KEY_OPTIONS = {
    sharedKey: false,
    ratchetSalt: "LKFrameEncryptionKey",
    ratchetWindowSize: 0,
    failureTolerance: -1,
    keyringSize: 16,
    keySize: 128,
};

async function keyMaterial(): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", new TextEncoder().encode("call key"), "HKDF", false, [
        "deriveBits",
        "deriveKey",
    ]);
}

/** Pipes frames through one worker transform and collects what comes out. */
async function transform(
    worker: ReturnType<typeof startWorker>,
    operation: "encode" | "decode",
    frames: FakeFrame[],
): Promise<FakeFrame[]> {
    const output: FakeFrame[] = [];
    const readableStream = new ReadableStream<FakeFrame>({
        start(controller) {
            for (const frame of frames) controller.enqueue(frame);
            controller.close();
        },
    });
    let finished!: () => void;
    const done = new Promise<void>((resolve) => (finished = resolve));
    const writableStream = new WritableStream<FakeFrame>({
        write(frame) {
            output.push(frame);
        },
        close: () => finished(),
        abort: () => finished(),
    });
    await worker.send(operation, {
        participantIdentity: IDENTITY,
        trackId: "screen-share",
        codec: "h264",
        readableStream,
        writableStream,
        hasPacketTrailer: false,
    });
    await done;
    return output;
}

async function encryptingWorkers(): Promise<{
    sender: ReturnType<typeof startWorker>;
    receiver: ReturnType<typeof startWorker>;
}> {
    const source = patchedWorkerSource();
    const sender = startWorker(source);
    const receiver = startWorker(source);
    const key = await keyMaterial();
    for (const worker of [sender, receiver]) {
        await worker.send("init", { keyProviderOptions: KEY_OPTIONS, loglevel: "silent" });
        await worker.send("enable", { enabled: true, participantIdentity: IDENTITY });
        await worker.send("setKey", { participantIdentity: IDENTITY, key, keyIndex: 0 });
    }
    return { sender, receiver };
}

function frame(bytes: number[], type: "key" | "delta" = "key"): FakeFrame {
    return {
        data: new Uint8Array(bytes).buffer,
        type,
        timestamp: 90_000,
        getMetadata: () => ({ synchronizationSource: 1234, payloadType: 102, mimeType: "video/H264" }),
    };
}

/**
 * WebRTC's H.264 depacketizer rebuilds every NAL unit with a four-byte start code, whatever the encoder wrote. The
 * encrypted remainder is escaped, so only the clear header changes on the way.
 */
function depacketize(data: ArrayBuffer): ArrayBuffer {
    const bytes = Array.from(new Uint8Array(data));
    const result: number[] = [];
    for (let index = 0; index < bytes.length; index++) {
        const shortStart =
            bytes[index] === 0 &&
            bytes[index + 1] === 0 &&
            bytes[index + 2] === 1 &&
            (index === 0 || bytes[index - 1] !== 0);
        if (shortStart) result.push(0);
        result.push(bytes[index]);
    }
    return new Uint8Array(result).buffer;
}

const SPS = [0x67, 0x42, 0xc0, 0x1f, 0xda, 0x01, 0x40, 0x16, 0xe8];
const PPS = [0x68, 0xce, 0x3c, 0x80];
const IDR = [0x65, 0x88, 0x84, 0x21, 0x43, 0x55, 0x66, 0x77, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70];
const P_SLICE = [0x41, 0x9a, 0x21, 0x43, 0x55, 0x66, 0x01, 0x02, 0x03];

async function roundTrip(input: FakeFrame): Promise<{ sent: FakeFrame; received: FakeFrame[] }> {
    const { sender, receiver } = await encryptingWorkers();
    const [sent] = await transform(sender, "encode", [input]);
    const arrived = { ...sent, data: depacketize(sent.data) };
    const received = await transform(receiver, "decode", [arrived]);
    return { sent, received };
}

describe("Element Call frame encryption worker", () => {
    it("decrypts a keyframe whose encoder wrote three-byte start codes", async () => {
        const plain = [0, 0, 1, ...SPS, 0, 0, 1, ...PPS, 0, 0, 1, ...IDR];
        const { sent, received } = await roundTrip(frame(plain));

        // A frame that fails authentication is dropped, which viewers see as a black share.
        expect(received).toHaveLength(1);
        // The clear header is sent in the form the receiver rebuilds, so both sides authenticate the same bytes.
        const header = [0, 0, 0, 1, ...SPS, 0, 0, 0, 1, ...PPS, 0, 0, 0, 1, 0x65, 0x88];
        expect(Array.from(new Uint8Array(sent.data).subarray(0, header.length))).toEqual(header);
        expect(Array.from(new Uint8Array(received[0].data))).toEqual([
            0,
            0,
            0,
            1,
            ...SPS,
            0,
            0,
            0,
            1,
            ...PPS,
            0,
            0,
            0,
            1,
            ...IDR,
        ]);
    });

    it("decrypts a delta frame whose encoder wrote a three-byte start code", async () => {
        const { received } = await roundTrip(frame([0, 0, 1, ...P_SLICE], "delta"));
        expect(received).toHaveLength(1);
        expect(Array.from(new Uint8Array(received[0].data))).toEqual([0, 0, 0, 1, ...P_SLICE]);
    });

    it("leaves frames with four-byte start codes unchanged", async () => {
        const plain = [0, 0, 0, 1, ...SPS, 0, 0, 0, 1, ...PPS, 0, 0, 0, 1, ...IDR];
        const { sent, received } = await roundTrip(frame(plain));
        expect(sent.data.byteLength).toBeGreaterThan(plain.length);
        expect(received).toHaveLength(1);
        expect(Array.from(new Uint8Array(received[0].data))).toEqual(plain);
    });

    it("finds the H.264 slice after an access unit delimiter and SEI", async () => {
        // An AUD (type 9) and SEI (type 6) read as H.265 slice types; the H.264 slice must still set the split.
        const aud = [0x09, 0xf0];
        const sei = [0x06, 0x05, 0x01, 0xff, 0x80];
        const plain = [
            0,
            0,
            0,
            1,
            ...aud,
            0,
            0,
            0,
            1,
            ...sei,
            0,
            0,
            0,
            1,
            ...SPS,
            0,
            0,
            0,
            1,
            ...PPS,
            0,
            0,
            0,
            1,
            ...IDR,
        ];
        const { sent, received } = await roundTrip(frame(plain));
        const header = [0, 0, 0, 1, ...aud, 0, 0, 0, 1, ...sei, 0, 0, 0, 1, ...SPS, 0, 0, 0, 1, ...PPS, 0, 0, 0, 1];
        expect(Array.from(new Uint8Array(sent.data).subarray(0, header.length + 2))).toEqual([...header, 0x65, 0x88]);
        expect(received).toHaveLength(1);
        expect(Array.from(new Uint8Array(received[0].data))).toEqual(plain);
    });
});
