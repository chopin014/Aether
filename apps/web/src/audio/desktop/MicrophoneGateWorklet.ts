/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { MicrophoneGate } from "./MicrophoneGate";
import { type MicrophoneGateWorkletOptions, type MicrophoneProcessorState } from "./MicrophoneProcessorState";
import { attenuationLimitDb, Denoiser, type DenoiserExports } from "./denoiser/Denoiser";
import { type DenoiserStatus } from "./denoiser/DenoiserStatus";
import { PlaybackLeakDetector } from "./PlaybackLeakDetector";

declare const sampleRate: number;

type Message =
    | MicrophoneProcessorState
    | { stop: true }
    | { denoiserModule: WebAssembly.Module }
    | { reportLevel: boolean };

/** Noise suppression is given up when it takes more than this share of real time for {@link OVERLOAD_SECONDS}. */
const OVERLOAD_LOAD = 0.7;
const OVERLOAD_SECONDS = 3;

/**
 * Input quieter than half the smallest step of 16-bit audio is no sound at all: what a muted or missing microphone
 * delivers. Even a quiet room puts a real microphone well above it.
 */
const SILENT_INPUT_PEAK = 1 / 65536;
/** How long the microphone must deliver no sound at all before it is reported as silent. */
const SILENT_INPUT_SECONDS = 5;

class MicrophoneGateWorklet extends AudioWorkletProcessor {
    private readonly gate = new MicrophoneGate(sampleRate);
    private stopped = false;
    private framesSinceReport = 0;
    private reportLevel = false;
    private noiseSuppression: number | null = null;
    private denoiser?: Denoiser;
    private denoised = new Float32Array(128);
    private denoiseMs = 0;
    private framesSinceLoadCheck = 0;
    private overloadedSeconds = 0;
    /** Tells when the microphone holds nothing but other applications' sound, while a playback is connected. */
    private leakDetector?: PlaybackLeakDetector;
    private silentFrames = 0;
    private reportedSilent = false;

    public constructor(options: AudioWorkletNodeOptions = {}) {
        super();
        const { denoiserModule, ...state } = options.processorOptions as MicrophoneGateWorkletOptions;
        this.applyState(state);
        if (denoiserModule) this.startDenoiser(denoiserModule);
        this.port.onmessage = (event: MessageEvent<Message>): void => {
            if ("stop" in event.data) this.stopped = true;
            else if ("denoiserModule" in event.data) this.startDenoiser(event.data.denoiserModule);
            else if ("reportLevel" in event.data) {
                this.reportLevel = event.data.reportLevel;
                this.framesSinceReport = 0;
            } else this.applyState(event.data);
        };
        this.port.postMessage({ ready: true });
    }

    private applyState(state: MicrophoneProcessorState): void {
        this.gate.configure(state.config);
        this.gate.setPushToTalkActive(state.pushToTalkActive);
        this.gate.setShortcutMuted(state.shortcutMuted);
        this.noiseSuppression = state.config.noiseSuppression ?? null;
        if (this.noiseSuppression !== null)
            this.denoiser?.setAttenuationLimit(attenuationLimitDb(this.noiseSuppression));
    }

    private report(status: DenoiserStatus): void {
        this.port.postMessage({ denoiser: status });
    }

    private startDenoiser(module: WebAssembly.Module): void {
        if (this.denoiser) return;
        try {
            // This loads the model on the audio thread. The context only carries this microphone, so nothing
            // else waits for it.
            const instance = new WebAssembly.Instance(module, {});
            const exports = instance.exports as unknown as DenoiserExports;
            this.denoiser = new Denoiser(exports, attenuationLimitDb(this.noiseSuppression ?? 100));
            this.report("active");
        } catch {
            this.report("failed");
        }
    }

    /** Stops noise suppression for the rest of this microphone, leaving the gate and volume in place. */
    private stopDenoiser(status: DenoiserStatus): void {
        this.denoiser = undefined;
        this.report(status);
    }

    /** Returns the block to gate: denoised when noise suppression runs, otherwise the input itself. */
    private denoise(input: Float32Array): Float32Array {
        if (this.noiseSuppression === null || !this.denoiser) return input;
        if (this.denoised.length !== input.length) this.denoised = new Float32Array(input.length);
        const started = Date.now();
        try {
            this.denoiser.process(input, this.denoised);
        } catch {
            this.stopDenoiser("failed");
            return input;
        }
        this.denoiseMs += Date.now() - started;
        this.framesSinceLoadCheck += input.length;
        if (this.framesSinceLoadCheck >= sampleRate) {
            const load = this.denoiseMs / ((this.framesSinceLoadCheck / sampleRate) * 1000);
            this.overloadedSeconds = load > OVERLOAD_LOAD ? this.overloadedSeconds + 1 : 0;
            this.denoiseMs = this.framesSinceLoadCheck = 0;
            // A processor that cannot keep up makes the whole microphone stutter, which is worse than noise.
            if (this.overloadedSeconds >= OVERLOAD_SECONDS) this.stopDenoiser("overloaded");
        }
        return this.denoised;
    }

    /**
     * Whether the microphone holds nothing but the system's playback, fed to the second input. Without that input
     * nothing is known, and the detector starts afresh when one is connected again. The microphone itself is never
     * changed: only the gate hears the answer.
     */
    private onlyPlayback(input: Float32Array, playback: Float32Array | undefined): boolean {
        if (!playback) {
            this.leakDetector = undefined;
            return false;
        }
        this.leakDetector ??= new PlaybackLeakDetector(sampleRate, input.length);
        return this.leakDetector.process(input, playback);
    }

    /** Tells the page when the microphone starts or stops delivering no sound at all, as a muted one does. */
    private watchSilence(input: Float32Array | undefined, frames: number): void {
        let peak = 0;
        if (input) for (const sample of input) peak = Math.max(peak, Math.abs(sample));
        if (peak >= SILENT_INPUT_PEAK) {
            this.silentFrames = 0;
            if (this.reportedSilent) {
                this.reportedSilent = false;
                this.port.postMessage({ inputSilent: false });
            }
            return;
        }
        this.silentFrames += frames;
        if (!this.reportedSilent && this.silentFrames >= sampleRate * SILENT_INPUT_SECONDS) {
            this.reportedSilent = true;
            this.port.postMessage({ inputSilent: true });
        }
    }

    public process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
        const output = outputs[0]?.[0];
        if (!output) return !this.stopped;
        if (this.stopped) {
            output.fill(0);
            return false;
        }
        const input = inputs[0]?.[0];
        this.watchSilence(input, output.length);
        if (input) {
            const playbackOnly = this.onlyPlayback(input, inputs[1]?.[0]);
            const block = this.denoise(input);
            const speech = block === input ? undefined : this.denoiser?.speechDetected;
            this.gate.processBlock(block, output, speech, playbackOnly);
        } else {
            output.fill(0);
        }
        if (this.reportLevel) this.framesSinceReport += output.length;
        if (this.reportLevel && this.framesSinceReport >= sampleRate / 20) {
            this.framesSinceReport = 0;
            this.port.postMessage({ level: this.gate.level, open: this.gate.open, threshold: this.gate.threshold });
        }
        return true;
    }
}

registerProcessor("aether-microphone-gate", MicrophoneGateWorklet);

/** Webpack's worklet loader replaces this export with the emitted module URL. */
export const microphoneGateWorkletUrl = "";
