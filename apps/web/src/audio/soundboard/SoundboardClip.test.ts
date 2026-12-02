/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom
import type { MatrixClient } from "matrix-js-sdk/src/matrix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SoundboardClip } from "./SoundboardClip";
import { SOUNDBOARD_MAX_BYTES } from "./Soundboard";
import { encodeSoundboardOpus } from "./SoundboardOpus";

// The real encoder runs in a worker, which the test environment lacks; SoundboardOpus.test.ts covers it.
vi.mock("./SoundboardOpus", () => ({
    SOUNDBOARD_OPUS_RATE: 48_000,
    SOUNDBOARD_OPUS_FRAME: 960,
    encodeSoundboardOpus: vi.fn(),
}));

describe("SoundboardClip", () => {
    const close = vi.fn();
    const decode = vi.fn();
    const source = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
    };
    const samples = Float32Array.from({ length: 40 * 8000 }, (_, i) => (i < 10 * 8000 ? 0.1 : 0.5));
    function file(): File {
        const input = new File(["audio"], "long-original.mp3", { type: "audio/mpeg" });
        Object.assign(input, { arrayBuffer: async () => new ArrayBuffer(1) });
        return input;
    }
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(encodeSoundboardOpus).mockResolvedValue(new Uint8Array([79, 103, 103, 83]));
        decode.mockResolvedValue({
            duration: 40,
            sampleRate: 8000,
            numberOfChannels: 2,
            getChannelData: () => samples,
        });
        vi.stubGlobal(
            "AudioContext",
            class {
                public decodeAudioData = decode;
                public close = close;
                public resume = vi.fn().mockResolvedValue(undefined);
                public createBufferSource = () => source;
                public destination = {};
                public createGain = () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() });
                public currentTime = 0;
            },
        );
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("accepts a longer source locally and exports only the selected samples as Ogg Opus", async () => {
        const clip = await SoundboardClip.load(file());
        expect(clip.duration).toBe(40);
        const exported = await clip.export(10, 40);
        expect(exported.name).toBe("long-original.ogg");
        expect(exported.type).toBe("audio/ogg");
        expect(new Uint8Array(await exported.arrayBuffer())).toEqual(new Uint8Array([79, 103, 103, 83]));
        const samples = vi.mocked(encodeSoundboardOpus).mock.calls[0][0];
        expect(samples).toHaveLength(30 * 48_000);
        expect(samples[0]).toBe(0.5);
        expect(samples.at(-1)).toBe(0.5);
        await clip.export(10, 20, 50);
        expect(vi.mocked(encodeSoundboardOpus).mock.calls[1][0][0]).toBe(0.25);
        // A partial final frame is dropped so the stored duration never exceeds the selection.
        await clip.export(0, 0.123);
        expect(vi.mocked(encodeSoundboardOpus).mock.calls[2][0]).toHaveLength(6 * 960);
        expect(clip.waveform(4)).toEqual([expect.closeTo(0.2), 1, 1, 1]);
        clip.dispose();
        expect(close).toHaveBeenCalledOnce();
    });
    it("rejects invalid ranges and oversized encodes rather than uploading them", async () => {
        const clip = await SoundboardClip.load(file());
        for (const [start, end] of [
            [-1, 5],
            [0, 31],
            [15, 41],
            [5, 5],
            [0, 0.01],
            [NaN, 10],
        ])
            await expect(clip.export(start, end)).rejects.toThrow("selection");
        expect(encodeSoundboardOpus).not.toHaveBeenCalled();
        vi.mocked(encodeSoundboardOpus).mockResolvedValueOnce(new Uint8Array(SOUNDBOARD_MAX_BYTES + 1));
        await expect(clip.export(0, 30)).rejects.toThrow("size");
        clip.dispose();
    });
    it("bounds source decoding and releases failed decoders", async () => {
        await expect(SoundboardClip.load(new File([], "empty.wav"))).rejects.toThrow("source size");
        await expect(SoundboardClip.load(new File([new Uint8Array(21 * 1024 * 1024)], "huge.wav"))).rejects.toThrow(
            "source size",
        );
        expect(decode).not.toHaveBeenCalled();
        decode.mockRejectedValueOnce(new Error("invalid audio"));
        await expect(SoundboardClip.load(file())).rejects.toThrow("invalid audio");
        decode.mockResolvedValueOnce({ duration: 601 });
        await expect(SoundboardClip.load(file())).rejects.toThrow("source duration");
        expect(close).toHaveBeenCalledTimes(2);
    });
    it("authenticates existing sound downloads and bounds their size", async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
        vi.stubGlobal("fetch", fetchMock);
        const client = {
            mxcUrlToHttp: vi.fn().mockReturnValue("https://provider.test/audio"),
            getAccessToken: () => "test-token",
        } as unknown as MatrixClient;
        const abort = new AbortController();
        const clip = await SoundboardClip.loadStored(client, "mxc://provider.test/audio", "Hello", abort.signal);
        expect(fetchMock).toHaveBeenCalledWith("https://provider.test/audio", {
            headers: { Authorization: "Bearer test-token" },
            signal: abort.signal,
        });
        expect(clip.name).toBe("Hello");
        clip.dispose();
        fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(SOUNDBOARD_MAX_BYTES + 1)));
        await expect(
            SoundboardClip.loadStored(client, "mxc://provider.test/audio", "Hello", abort.signal),
        ).rejects.toThrow("size");
    });
    it("previews exactly the selection and stops playback on completion or disposal", async () => {
        vi.useFakeTimers();
        const clip = await SoundboardClip.load(file());
        const update = vi.fn();
        await clip.preview(4, 9, update);
        expect(source.start).toHaveBeenCalledWith(0, 4, 5);
        expect(update).toHaveBeenCalledWith(4, true);
        source.onended!();
        expect(update).toHaveBeenLastCalledWith(4, false);
        expect(vi.getTimerCount()).toBe(0);
        await clip.preview(8, 18, update);
        clip.dispose();
        expect(source.stop).toHaveBeenCalledTimes(2);
        expect(source.disconnect).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);
    });
});
