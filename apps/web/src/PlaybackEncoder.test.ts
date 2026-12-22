import { describe, expect, it, vi } from "vitest";

import { PlaybackEncoder } from "./PlaybackEncoder";

const workerFactory = vi.hoisted(() => vi.fn());
const workerCall = vi.hoisted(() => vi.fn());

vi.mock("./workers/playbackWorkerFactory", () => ({
    default: workerFactory,
}));

vi.mock("./WorkerManager", () => ({
    WorkerManager: vi.fn().mockImplementation(function () {
        return { call: workerCall };
    }),
}));

describe("PlaybackEncoder", () => {
    it("defers worker creation until getPlaybackWaveform is called", async () => {
        const encoder = PlaybackEncoder.instance;
        expect(workerFactory).not.toHaveBeenCalled();

        workerCall.mockResolvedValue({ waveform: [0.1, 0.5, 0.2] });

        await expect(encoder.getPlaybackWaveform(new Float32Array([0.2, 0.8]))).resolves.toEqual([0.1, 0.5, 0.2]);
        expect(workerFactory).toHaveBeenCalledTimes(1);

        await encoder.getPlaybackWaveform(new Float32Array([0.3]));
        expect(workerFactory).toHaveBeenCalledTimes(1);
    });
});
