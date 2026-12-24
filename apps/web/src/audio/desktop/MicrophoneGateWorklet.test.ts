import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { type MicrophoneGateWorkletOptions, type MicrophoneProcessorState } from "./MicrophoneProcessorState";
import { Denoiser } from "./denoiser/Denoiser";

interface TestProcessor {
    port: {
        onmessage: (event: {
            data:
                | MicrophoneProcessorState
                | { stop: true }
                | { denoiserModule: WebAssembly.Module }
                | { reportLevel: boolean };
        }) => void;
        postMessage: ReturnType<typeof vi.fn>;
    };
    process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
}

let Processor: new (
    options: AudioWorkletNodeOptions & { processorOptions?: MicrophoneGateWorkletOptions },
) => TestProcessor;
let denoiserModule: WebAssembly.Module;

const state: MicrophoneProcessorState = {
    config: { volume: 1, threshold: null, pushToTalk: true },
    pushToTalkActive: false,
    shortcutMuted: false,
};

beforeAll(async () => {
    vi.stubGlobal("sampleRate", 48000);
    vi.stubGlobal(
        "AudioWorkletProcessor",
        class {
            public port = { onmessage: null, postMessage: vi.fn() };
        },
    );
    vi.stubGlobal("registerProcessor", (_name: string, constructor: typeof Processor) => {
        Processor = constructor;
    });
    await import("./MicrophoneGateWorklet");
    denoiserModule = await WebAssembly.compile(
        readFileSync(new URL("./denoiser/aether-denoiser.wasm", import.meta.url)),
    );
});

afterAll(() => vi.unstubAllGlobals());

describe("MicrophoneGateWorklet", () => {
    it("starts closed and applies hold state atomically before the next audio block", () => {
        const processor = new Processor({ processorOptions: state });
        const input = new Float32Array(128).fill(0.5);
        const output = new Float32Array(128).fill(1);
        processor.process([[input]], [[output]]);
        expect(output.every((sample) => sample === 0)).toBe(true);

        processor.port.onmessage({ data: { ...state, pushToTalkActive: true } });
        for (let i = 0; i < 20; i++) processor.process([[input]], [[output]]);
        expect(output[127]).toBeGreaterThan(0.4);

        processor.port.onmessage({ data: { ...state, pushToTalkActive: true, shortcutMuted: true } });
        processor.process([[input]], [[output]]);
        expect(output.every((sample) => sample === 0)).toBe(true);
    });

    it("outputs silence when input disappears and stops without a final audible block", () => {
        const processor = new Processor({ processorOptions: { ...state, pushToTalkActive: true } });
        const input = new Float32Array(128).fill(0.5);
        const output = new Float32Array(128).fill(1);
        expect(processor.process([], [[output]])).toBe(true);
        expect(output.every((sample) => sample === 0)).toBe(true);
        processor.port.onmessage({ data: { stop: true } });
        expect(processor.process([[input]], [[output]])).toBe(false);
        expect(output.every((sample) => sample === 0)).toBe(true);
        expect(processor.process([], [])).toBe(false);
    });

    it("limits meter updates to twenty per second while processing every block", () => {
        const processor = new Processor({ processorOptions: { ...state, pushToTalkActive: true } });
        processor.port.onmessage({ data: { reportLevel: true } });
        const input = new Float32Array(128).fill(0.5);
        const output = new Float32Array(128);
        for (let i = 0; i < 18; i++) processor.process([[input]], [[output]]);
        expect(processor.port.postMessage).toHaveBeenCalledExactlyOnceWith({ ready: true });
        processor.process([[input]], [[output]]);
        expect(processor.port.postMessage).toHaveBeenCalledWith({
            level: expect.closeTo(-6.02, 1),
            open: true,
            threshold: null,
        });
        expect(processor.port.postMessage).toHaveBeenCalledTimes(2);
    });

    it("only sends meter messages while a surface requests them", () => {
        const processor = new Processor({ processorOptions: { ...state, pushToTalkActive: true } });
        const input = new Float32Array(128).fill(0.5);
        const output = new Float32Array(128);
        for (let i = 0; i < 375; i++) processor.process([[input]], [[output]]);
        expect(output[127]).toBeGreaterThan(0.4);
        expect(processor.port.postMessage).toHaveBeenCalledExactlyOnceWith({ ready: true });

        processor.port.onmessage({ data: { reportLevel: true } });
        for (let i = 0; i < 19; i++) processor.process([[input]], [[output]]);
        expect(processor.port.postMessage).toHaveBeenCalledTimes(2);

        processor.port.onmessage({ data: { reportLevel: false } });
        for (let i = 0; i < 375; i++) processor.process([[input]], [[output]]);
        expect(processor.port.postMessage).toHaveBeenCalledTimes(2);
    });

    /** Processes `seconds` of the given block, or of no input at all. */
    function feed(processor: TestProcessor, seconds: number, input?: Float32Array): void {
        const output = new Float32Array(128);
        for (let i = 0; i < (48000 * seconds) / 128; i++) processor.process(input ? [[input]] : [], [[output]]);
    }

    it("reports a microphone that delivers no sound for five seconds, and when sound returns", () => {
        const processor = new Processor({ processorOptions: state });
        const silence = new Float32Array(128);
        feed(processor, 4.9, silence);
        expect(processor.port.postMessage).not.toHaveBeenCalledWith({ inputSilent: true });
        feed(processor, 0.2, silence);
        expect(processor.port.postMessage).toHaveBeenCalledWith({ inputSilent: true });
        feed(processor, 5, silence);
        expect(processor.port.postMessage).toHaveBeenCalledTimes(2);

        feed(processor, 128 / 48000, new Float32Array(128).fill(0.01));
        expect(processor.port.postMessage).toHaveBeenLastCalledWith({ inputSilent: false });
        expect(processor.port.postMessage).toHaveBeenCalledTimes(3);
    });

    it("counts missing input as silence", () => {
        const processor = new Processor({ processorOptions: state });
        feed(processor, 5.1);
        expect(processor.port.postMessage).toHaveBeenCalledWith({ inputSilent: true });
    });

    it("does not take a quiet room for a silent microphone", () => {
        const processor = new Processor({ processorOptions: state });
        // About -80 dB relative to full scale, quieter than the background of any real room.
        const quiet = Float32Array.from({ length: 128 }, (_, i) => (i % 2 ? 1 : -1) * 1e-4);
        const silence = new Float32Array(128);
        for (let i = 0; i < 20; i++) {
            feed(processor, 0.5, silence);
            feed(processor, 128 / 48000, quiet);
        }
        expect(processor.port.postMessage).not.toHaveBeenCalledWith({ inputSilent: true });
    });
});

// These run the real model, which takes most of a second to load.
describe("MicrophoneGateWorklet with noise suppression", { timeout: 30000 }, () => {
    const suppressed: MicrophoneProcessorState = {
        config: { volume: 1, threshold: "auto", pushToTalk: false, noiseSuppression: 100, voiceDetection: true },
        pushToTalkActive: false,
        shortcutMuted: false,
    };

    /** Repeatable white noise blocks at about -30 dB relative to full scale. */
    function noiseBlock(seed: { value: number }): Float32Array {
        return Float32Array.from({ length: 128 }, () => {
            seed.value = (seed.value * 1103515245 + 12345) & 0x7fffffff;
            return ((seed.value / 0x7fffffff) * 2 - 1) * 0.055;
        });
    }

    /** Processes `seconds` of noise and returns the loudest sample of the last half second. */
    function runNoise(processor: TestProcessor, seconds: number): number {
        const seed = { value: 1 };
        let loudest = 0;
        const blocks = (48000 * seconds) / 128;
        for (let i = 0; i < blocks; i++) {
            const output = new Float32Array(128);
            processor.process([[noiseBlock(seed)]], [[output]]);
            if (i > blocks - 48000 / 2 / 128) loudest = Math.max(loudest, ...output.map(Math.abs));
        }
        return loudest;
    }

    afterEach(() => vi.restoreAllMocks());

    it("removes noise before the gate, so noise alone never opens the microphone", () => {
        const processor = new Processor({ processorOptions: { ...suppressed, denoiserModule } });
        expect(processor.port.postMessage).toHaveBeenCalledWith({ denoiser: "active" });
        expect(runNoise(processor, 1.5)).toBe(0);
    });

    it("sends the microphone as it is when noise suppression is off", () => {
        const processor = new Processor({
            processorOptions: {
                ...suppressed,
                config: { ...suppressed.config, threshold: null, noiseSuppression: null },
                denoiserModule,
            },
        });
        expect(runNoise(processor, 0.6)).toBeGreaterThan(0.05);
    });

    it("starts noise suppression that arrives after the microphone", () => {
        const processor = new Processor({ processorOptions: suppressed });
        processor.port.onmessage({ data: { denoiserModule } });
        expect(processor.port.postMessage).toHaveBeenCalledWith({ denoiser: "active" });
        expect(runNoise(processor, 1.5)).toBe(0);
    });

    it("keeps gating the microphone when noise suppression cannot start", async () => {
        const empty = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
        const processor = new Processor({
            processorOptions: {
                ...suppressed,
                config: { ...suppressed.config, pushToTalk: true },
                denoiserModule: empty,
            },
        });
        expect(processor.port.postMessage).toHaveBeenCalledWith({ denoiser: "failed" });
        // Push to talk is not pressed, so nothing may get through even without the model.
        expect(runNoise(processor, 0.3)).toBe(0);
    });

    it("turns noise suppression off when the computer cannot keep up, and keeps the microphone", () => {
        const processor = new Processor({
            processorOptions: { ...suppressed, config: { ...suppressed.config, threshold: null }, denoiserModule },
        });
        // Every block appears to take 5 ms, far longer than the 2.7 ms of audio it holds.
        let now = 0;
        vi.spyOn(Date, "now").mockImplementation(() => (now += 5));
        runNoise(processor, 3.2);
        expect(processor.port.postMessage).toHaveBeenCalledWith({ denoiser: "overloaded" });
        expect(runNoise(processor, 0.6)).toBeGreaterThan(0.05);
    });

    it("keeps noise suppression running within its supported processing budget", () => {
        const processor = new Processor({
            processorOptions: { ...suppressed, config: { ...suppressed.config, threshold: null }, denoiserModule },
        });
        // One ms per 2.7 ms block consumes 37.5% of a core, within the 70% cutoff.
        let now = 0;
        vi.spyOn(Date, "now").mockImplementation(() => ++now);
        runNoise(processor, 3.2);
        expect(processor.port.postMessage).not.toHaveBeenCalledWith({ denoiser: "overloaded" });
    });

    it("tolerates a brief CPU spike and resets the sustained-load window after recovery", () => {
        const processor = new Processor({ processorOptions: { ...suppressed, denoiserModule } });
        let now = 0;
        let cost = 5;
        vi.spyOn(Date, "now").mockImplementation(() => (now += cost));
        runNoise(processor, 2.1);
        cost = 0;
        runNoise(processor, 1.1);
        cost = 5;
        runNoise(processor, 2.1);
        expect(processor.port.postMessage).not.toHaveBeenCalledWith({ denoiser: "overloaded" });
    });

    /** Repeatable voiced blocks: a 380 Hz tone with a slow swell, which the model keeps as speech. */
    function voiceBlocks(seconds: number): Float32Array[] {
        return Array.from({ length: (48000 * seconds) / 128 }, (_, block) =>
            Float32Array.from({ length: 128 }, (_, i) => {
                const t = block * 128 + i;
                return 0.3 * Math.sin(t * 0.05) * Math.sin(t * 0.0007);
            }),
        );
    }

    /** Processes the blocks and returns the loudest sample of their last half second, or NaN if any was not finite. */
    function runVoice(processor: TestProcessor, blocks: Float32Array[]): number {
        let loudest = 0;
        blocks.forEach((input, i) => {
            const output = new Float32Array(128);
            processor.process([[input]], [[output]]);
            if (output.some((sample) => !Number.isFinite(sample))) loudest = NaN;
            else if (i > blocks.length - 48000 / 2 / 128) loudest = Math.max(loudest, ...output.map(Math.abs));
        });
        return loudest;
    }

    const openGate = { ...suppressed, config: { ...suppressed.config, threshold: null, voiceDetection: false } };

    it.each([NaN, Infinity, -1e12])("keeps the microphone after the driver delivers a sample of %d", (sample) => {
        const processor = new Processor({ processorOptions: { ...openGate, denoiserModule } });
        const blocks = voiceBlocks(3);
        blocks[375][7] = sample;
        expect(runVoice(processor, blocks)).toBeGreaterThan(0.15);
    });

    it("restarts noise suppression whose output stops being valid audio", () => {
        const processor = new Processor({ processorOptions: { ...openGate, denoiserModule } });
        const process = Denoiser.prototype.process;
        const broken = vi.spyOn(Denoiser.prototype, "process").mockImplementation(function (
            this: Denoiser,
            input,
            output,
        ) {
            process.call(this, input, output);
            output[0] = NaN;
        });
        runVoice(processor, voiceBlocks(128 / 48000));
        broken.mockRestore();

        expect(processor.port.postMessage).toHaveBeenCalledWith({ denoiserRestarted: true });
        expect(runVoice(processor, voiceBlocks(1))).toBeGreaterThan(0.15);
    });

    it("gives up noise suppression that keeps producing invalid audio, and keeps the microphone", () => {
        const processor = new Processor({ processorOptions: { ...openGate, denoiserModule } });
        vi.spyOn(Denoiser.prototype, "process").mockImplementation((_input, output) => output.fill(NaN));
        const loudest = runVoice(processor, voiceBlocks(0.5));

        // Ready and active, then three restarts that each start it again, then the last breakage gives it up.
        expect(processor.port.postMessage).toHaveBeenCalledTimes(2 + 3 * 2 + 1);
        expect(processor.port.postMessage).toHaveBeenLastCalledWith({ denoiser: "failed" });
        expect(loudest).toBeGreaterThan(0.15);
    });
});
