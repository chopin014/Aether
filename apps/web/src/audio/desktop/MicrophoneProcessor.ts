/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";
import { type ElementCallMicrophoneProcessor } from "@element-hq/element-call-component/api";

import { type MicrophoneGateConfig } from "./MicrophoneGate";
import { type MicrophoneGateWorkletOptions, type MicrophoneProcessorState } from "./MicrophoneProcessorState";
import { loadMicrophoneGateWorklet } from "./microphoneGateWorkletFactory";
import { DENOISER_SAMPLE_RATE } from "./denoiser/Denoiser";
import { type DenoiserStatus } from "./denoiser/DenoiserStatus";
import { PreparedMicrophoneGraph } from "./PreparedMicrophoneGraph";
import { loadDenoiserModule } from "./denoiser/loadDenoiserModule";
import { keepRealtimeClock } from "./keepRealtimeClock";
import { lingerCapture } from "./lingerCapture";
import { capturePlaybackReference } from "./DesktopAudioCapture";

/** How long after a call's microphone is released before the next call's graph is prepared, if it left none. */
export const REPREPARE_AFTER_LEAVE_MS = 3000;
/**
 * How long the audio context of a call that ended is kept for the next one. Opening or closing a low-latency context
 * opens or closes an output stream, and on PipeWire that reconfigures the sound server and breaks up whatever is
 * playing, such as the leave cue or a quick rejoin's join cue. Reusing it changes nothing on the device.
 */
export const SPARE_CONTEXT_MS = 5 * 60_000;

/**
 * How long a prepared graph waits for a call before it is let go. Building one costs a fraction of a second of CPU (the
 * noise suppression model) and opens an output stream, which on PipeWire breaks up whatever is playing; it is built
 * again when the person comes back to the app. Kept for minutes, the graph is rebuilt rarely rather than on every
 * return after a short break, while an app left alone still lets it go.
 */
export const PREPARED_GRAPH_MS = 10 * 60_000;

/** What LiveKit gives a track processor when it starts or restarts. */
interface ProcessorOptions {
    kind: "audio";
    track: MediaStreamTrack;
    /** LiveKit's shared context, which also plays the call. Unused: see {@link MicrophoneProcessor.init}. */
    audioContext?: AudioContext;
}

/**
 * Reports the microphone level, whether samples are allowed through and the threshold in use (null when there is
 * none), at most twenty times per second.
 */
export type MicrophoneLevelListener = (levelDb: number, open: boolean, thresholdDb: number | null) => void;

/** Reports what became of noise suppression for one microphone graph. */
export type DenoiserStatusListener = (status: DenoiserStatus) => void;

/**
 * Why the microphone is not heard although the user has not muted it: the system reports it muted, as a headset's
 * mute switch does (`muted`), or it delivers no sound at all, as an unplugged or broken one does (`no_input`).
 */
export type MicrophoneInputProblem = "muted" | "no_input";

/** Reports the microphone's input problem whenever it changes, or null once there is none. */
export type MicrophoneInputProblemListener = (problem: MicrophoneInputProblem | null) => void;

/**
 * Applies noise suppression, microphone gain, sensitivity and hold shortcuts on the audio thread. The root
 * follows settings; each outgoing connection gets its own graph, so reconnects and multiple SFUs cannot destroy
 * another sender.
 */
export class MicrophoneProcessor implements ElementCallMicrophoneProcessor {
    public readonly name = "aether-microphone";
    public processedTrack?: MediaStreamTrack;
    private levelListener?: MicrophoneLevelListener;
    public onDenoiserStatus?: DenoiserStatusListener;

    /** Subscribe to the meter only while a surface displays it. Calls do not need audio-thread meter messages. */
    public get onLevel(): MicrophoneLevelListener | undefined {
        return this.levelListener;
    }

    public set onLevel(listener: MicrophoneLevelListener | undefined) {
        this.levelListener = listener;
        this.processor?.port.postMessage({ reportLevel: Boolean(listener) });
    }

    private context?: AudioContext;
    /** Lets go of the captured microphone, see {@link lingerCapture}. */
    private releaseCapture?: () => void;
    private source?: MediaStreamAudioSourceNode;
    private processor?: AudioWorkletNode;
    private destination?: MediaStreamAudioDestinationNode;
    /** Whether this graph's processor was given the noise suppression model. */
    private hasDenoiser = false;
    /** What this graph's processor last reported about noise suppression. */
    private denoiserStatus?: DenoiserStatus;
    /** Whether this graph's processor broke, so that no other call is given it. */
    private crashed = false;
    /** The system's playback, fed to the processor's second input so that it can be removed from the microphone. */
    private playback?: { stream: MediaStream; source: MediaStreamAudioSourceNode };
    /** Counts playback requests, so that one that resolves after its graph changed is let go. */
    private playbackTicket = 0;
    private playbackPending = false;
    private pushToTalkActive = false;
    private shortcutMuted = false;
    /** Whether the system reports the captured microphone muted. */
    private inputMuted = false;
    /** Whether the captured microphone was disconnected. */
    private inputEnded = false;
    /** Whether the captured microphone has delivered no sound at all for a while. */
    private inputSilent = false;
    private stopWatchingInput?: () => void;
    /** Root: the input problem of each microphone graph that has one. */
    private readonly inputProblems = new Map<MicrophoneProcessor, MicrophoneInputProblem>();
    private readonly inputProblemListeners = new Set<MicrophoneInputProblemListener>();
    private generation = 0;
    private readonly children = new Set<MicrophoneProcessor>();
    private prepared?: { graph: PreparedMicrophoneGraph; ready: Promise<void>; denoiser: boolean };
    private preparationTimer?: ReturnType<typeof setTimeout>;
    private preparationEnabled = false;
    private preparingGraph?: PreparedMicrophoneGraph;
    private takePrepared?: () => MicrophoneProcessor["prepared"];

    /** Prepare one disconnected graph; it expires instead of retaining an idle audio engine indefinitely. */
    public prepare(): void {
        this.preparationEnabled = true;
        // Right after a call, the graph is prepared once the leave cue has played (see prepareAfterLeave): pointing at
        // a voice channel to rejoin must not build it sooner, which broke up the leave cue.
        if (this.prepared || this.children.size || this.reprepareTimer) return;
        const graph = new PreparedMicrophoneGraph(this.claimSpareContext());
        const prepared = { graph, ready: graph.initialize(this.state), denoiser: this.wantsDenoiser(this.config) };
        this.prepared = prepared;
        void prepared.ready.catch(() => {
            if (this.prepared === prepared) this.discardPrepared();
        });
        this.preparationTimer = setTimeout(() => this.discardPrepared(), PREPARED_GRAPH_MS);
    }

    private reprepareTimer?: ReturnType<typeof setTimeout>;

    /**
     * Prepare the next call's graph once the leave cue has played, if the call that just ended left none (its graph
     * broke, or no longer fits the settings). Building a graph while a microphone is open holds up every sound the
     * page plays, which is heard as the leave cue crackling.
     */
    private prepareAfterLeave(): void {
        clearTimeout(this.reprepareTimer);
        this.reprepareTimer = setTimeout(() => {
            this.reprepareTimer = undefined;
            if (this.preparationEnabled) this.prepare();
        }, REPREPARE_AFTER_LEAVE_MS);
    }

    /** Stop preparing and release an unused graph when leaving the account. */
    public clearPrepared(): void {
        this.preparationEnabled = false;
        clearTimeout(this.reprepareTimer);
        this.reprepareTimer = undefined;
        this.discardPrepared();
        void this.claimSpareContext()
            ?.close()
            .catch((error) => logger.debug("Could not close microphone processing", error));
    }

    private spare?: { context: AudioContext; timer: ReturnType<typeof setTimeout> };

    /** Root: keeps the context of a call that ended for the next call, while calls are being prepared for. */
    private readonly keepSpareContext = (context: AudioContext): void => {
        if (!this.preparationEnabled || this.spare || context.state === "closed") {
            void context.close().catch((error) => logger.debug("Could not close microphone processing", error));
            return;
        }
        const timer = setTimeout(() => {
            if (this.spare?.context !== context) return;
            this.spare = undefined;
            void context.close().catch((error) => logger.debug("Could not close microphone processing", error));
        }, SPARE_CONTEXT_MS);
        this.spare = { context, timer };
    };

    /** Root: the kept context, for the next graph to be built in. */
    private readonly claimSpareContext = (): AudioContext | undefined => {
        const spare = this.spare;
        this.spare = undefined;
        if (!spare) return undefined;
        clearTimeout(spare.timer);
        return spare.context.state === "closed" ? undefined : spare.context;
    };

    /**
     * Root: keeps the graph of a call that ended as the next call's prepared graph, for as long as it would keep the
     * context alone. A graph that does not fit the current settings gives up only its context.
     */
    private readonly keepCallGraph = (graph: PreparedMicrophoneGraph, denoiser: boolean): void => {
        if (!this.preparationEnabled || this.prepared || denoiser !== this.wantsDenoiser(this.config)) {
            this.keepSpareContext(graph.release());
            return;
        }
        this.prepared = { graph, ready: Promise.resolve(), denoiser };
        clearTimeout(this.preparationTimer);
        this.preparationTimer = setTimeout(() => this.discardPrepared(), SPARE_CONTEXT_MS);
    };

    /** Children: hand a call's graph back to the root for the next call. */
    private returnGraph?: (graph: PreparedMicrophoneGraph, denoiser: boolean) => void;
    /** Children: hand a call's context back to the root, or close it. */
    private returnContext?: (context: AudioContext) => void;
    /** Children: take the root's kept context. */
    private takeSpareContext?: () => AudioContext | undefined;
    /** Tells the root this graph's input problem. A root used on its own, as by the microphone test, is its own root. */
    private reportInputProblem = (problem: MicrophoneInputProblem | null): void => this.setInputProblem(this, problem);

    /** Root: what keeps any call's microphone from being heard, or null when nothing does. */
    public get inputProblem(): MicrophoneInputProblem | null {
        const problems = [...this.inputProblems.values()];
        if (problems.includes("muted")) return "muted";
        return problems[0] ?? null;
    }

    /**
     * Root: calls the listener whenever {@link inputProblem} changes.
     * @returns A function that stops calling it.
     */
    public onInputProblem(listener: MicrophoneInputProblemListener): () => void {
        this.inputProblemListeners.add(listener);
        return () => this.inputProblemListeners.delete(listener);
    }

    /** Root: records one graph's input problem and tells the listeners if the overall problem changed. */
    private readonly setInputProblem = (graph: MicrophoneProcessor, problem: MicrophoneInputProblem | null): void => {
        const before = this.inputProblem;
        if (problem) this.inputProblems.set(graph, problem);
        else this.inputProblems.delete(graph);
        const after = this.inputProblem;
        if (after === before) return;
        for (const listener of this.inputProblemListeners) listener(after);
    };

    /** Follows whether the system mutes the captured microphone, or it is disconnected. */
    private watchInput(track: MediaStreamTrack): void {
        const update = (): void => {
            this.inputMuted = track.muted;
            this.inputEnded = track.readyState === "ended";
            this.updateInputProblem();
        };
        for (const event of ["mute", "unmute", "ended"]) track.addEventListener(event, update);
        this.stopWatchingInput = (): void => {
            for (const event of ["mute", "unmute", "ended"]) track.removeEventListener(event, update);
        };
        update();
    }

    private updateInputProblem(): void {
        let problem: MicrophoneInputProblem | null = null;
        if (this.inputMuted) problem = "muted";
        else if (this.inputEnded || this.inputSilent) problem = "no_input";
        this.reportInputProblem(problem);
    }

    private discardPrepared(): void {
        clearTimeout(this.preparationTimer);
        this.prepared?.graph.close();
        this.prepared = undefined;
    }

    private claimPrepared = (): MicrophoneProcessor["prepared"] => {
        const prepared = this.prepared;
        this.prepared = undefined;
        clearTimeout(this.preparationTimer);
        return prepared;
    };

    public constructor(
        private config: MicrophoneGateConfig,
        private readonly onDestroyed?: () => void,
    ) {}

    /** Give a newly captured microphone an independent processor with the current settings and hold state. */
    public createProcessor = (): MicrophoneProcessor => {
        const child = new MicrophoneProcessor(this.config, () => {
            this.children.delete(child);
            if (this.preparationEnabled) this.prepareAfterLeave();
        });
        child.takePrepared = this.claimPrepared;
        child.returnGraph = this.keepCallGraph;
        child.returnContext = this.keepSpareContext;
        child.takeSpareContext = this.claimSpareContext;
        child.onDenoiserStatus = (status): void => this.onDenoiserStatus?.(status);
        child.reportInputProblem = (problem): void => this.setInputProblem(child, problem);
        child.setPushToTalkActive(this.pushToTalkActive);
        child.setShortcutMuted(this.shortcutMuted);
        this.children.add(child);
        return child;
    };

    public setConfig(config: MicrophoneGateConfig): void {
        const wantsDenoiser = !this.wantsDenoiser(this.config) && this.wantsDenoiser(config);
        if (this.prepared && this.prepared.denoiser !== this.wantsDenoiser(config)) this.discardPrepared();
        this.config = config;
        this.sendState();
        this.updatePlayback();
        // A graph started without noise suppression receives it once it is compiled.
        if (wantsDenoiser && this.processor) void this.sendDenoiser(this.generation);
        for (const child of this.children) child.setConfig(config);
        if (this.preparationEnabled) this.prepare();
    }

    public setPushToTalkActive(active: boolean): void {
        this.pushToTalkActive = active;
        this.sendState();
        for (const child of this.children) child.setPushToTalkActive(active);
    }

    /** Temporarily silence the microphone without overwriting an explicit mute/deafen preference. */
    public setShortcutMuted(muted: boolean): void {
        this.shortcutMuted = muted;
        this.sendState();
        for (const child of this.children) child.setShortcutMuted(muted);
    }

    private get state(): MicrophoneProcessorState {
        return { config: this.config, pushToTalkActive: this.pushToTalkActive, shortcutMuted: this.shortcutMuted };
    }

    private sendState(): void {
        this.processor?.port.postMessage(this.state);
    }

    private wantsDenoiser(config: MicrophoneGateConfig): boolean {
        return config.noiseSuppression !== undefined && config.noiseSuppression !== null;
    }

    /** Compiles noise suppression, or explains why there is none: the microphone then works without it. */
    private async compileDenoiser(): Promise<WebAssembly.Module | undefined> {
        try {
            return await loadDenoiserModule();
        } catch (error) {
            logger.warn("Could not load noise suppression; the microphone is sent without it", error);
            this.onDenoiserStatus?.("failed");
            return undefined;
        }
    }

    private async sendDenoiser(generation: number): Promise<void> {
        const denoiserModule = await this.compileDenoiser();
        if (denoiserModule && generation === this.generation && this.processor) {
            this.processor.port.postMessage({ denoiserModule });
            this.hasDenoiser = true;
        }
    }

    /**
     * Builds this microphone's graph in a context of its own at the model's sample rate, rather than in LiveKit's
     * shared context: loading and running the model then cannot hold up the audio of everyone else in the call.
     */
    public async init({ track }: ProcessorOptions): Promise<void> {
        const generation = ++this.generation;
        // A restarted microphone, as after switching devices, takes back its own graph below.
        this.closeGraph(true);
        this.releaseCapture = lingerCapture(track);
        let prepared = this.takePrepared?.() ?? this.claimPrepared();
        if (prepared && prepared.denoiser !== this.wantsDenoiser(this.config)) {
            prepared.graph.close();
            prepared = undefined;
        }
        if (prepared) {
            this.preparingGraph = prepared.graph;
            await prepared.ready.catch(() => {});
            this.preparingGraph = undefined;
            // Noise suppression may have been switched while the graph was still being prepared. The graph then
            // has the wrong model (or none), and setConfig could not fix it because the node was not ours yet.
            const stillMatches = prepared.denoiser === this.wantsDenoiser(this.config);
            if (!stillMatches) prepared.graph.close();
            if (!stillMatches || !prepared.graph.usable) {
                prepared = undefined;
            }
        }
        if (generation !== this.generation) {
            prepared?.graph.close();
            throw new Error("Microphone processing was cancelled");
        }
        // A quick rejoin finds no prepared graph yet, but the last call's context: building in it opens no new stream.
        const context =
            prepared?.graph.context ??
            this.takeSpareContext?.() ??
            new AudioContext({ sampleRate: DENOISER_SAMPLE_RATE, latencyHint: "interactive" });
        this.context = context;
        const [denoiserModule] = await Promise.all([
            this.wantsDenoiser(this.config) && !prepared ? this.compileDenoiser() : undefined,
            prepared ? undefined : loadMicrophoneGateWorklet(context),
        ]).catch((error) => {
            if (generation === this.generation) this.closeGraph();
            throw error;
        });
        if (generation !== this.generation) throw new Error("Microphone processing was cancelled");
        try {
            const processorOptions: MicrophoneGateWorkletOptions = { ...this.state, denoiserModule };
            this.processor =
                prepared?.graph.processor ??
                new AudioWorkletNode(context, "aether-microphone-gate", {
                    // The microphone, then the system's playback that is removed from it.
                    numberOfInputs: 2,
                    numberOfOutputs: 1,
                    outputChannelCount: [1],
                    channelCount: 1,
                    channelCountMode: "explicit",
                    processorOptions,
                });
            type Report =
                | { level: number; open: boolean; threshold: number | null }
                | { denoiser: DenoiserStatus }
                | { inputSilent: boolean }
                | { ready: true };
            this.hasDenoiser = prepared ? prepared.denoiser : denoiserModule !== undefined;
            this.processor.port.onmessage = (event: MessageEvent<Report>): void => {
                if (generation !== this.generation) return;
                if ("denoiser" in event.data) this.reportDenoiser(event.data.denoiser);
                else if ("inputSilent" in event.data) {
                    this.inputSilent = event.data.inputSilent;
                    this.updateInputProblem();
                } else if ("level" in event.data)
                    this.onLevel?.(event.data.level, event.data.open, event.data.threshold);
            };
            // A prepared node has never seen capture. Apply current mute/PTT settings before connecting its source.
            this.processor.port.postMessage({ reportLevel: Boolean(this.onLevel) });
            this.sendState();
            if (prepared?.graph.denoiserStatus) this.reportDenoiser(prepared.graph.denoiserStatus);
            this.source = context.createMediaStreamSource(new MediaStream([track]));
            this.destination = context.createMediaStreamDestination();
            this.processedTrack = this.destination.stream.getAudioTracks()[0];
            if (!this.processedTrack) throw new Error("Microphone processing produced no audio track");
            const output = this.processedTrack;
            this.processor.onprocessorerror = (): void => {
                // A crashed worklet must never cause LiveKit to resume the unprocessed microphone.
                this.crashed = true;
                output.enabled = false;
                track.enabled = false;
                logger.error("Microphone processing stopped; the microphone has been silenced");
            };
            this.source.connect(this.processor);
            this.processor.connect(this.destination);
            this.updatePlayback();
            this.watchInput(track);
            // Nothing in this graph reaches the speakers, which would otherwise let Chromium slow its clock.
            keepRealtimeClock(context);
            // Electron lets audio start without a gesture, but a context can still begin suspended.
            if (context.state === "suspended") {
                context.resume().catch((error) => logger.warn("Could not start microphone processing", error));
            }
        } catch (error) {
            this.closeGraph();
            throw error;
        }
    }

    private reportDenoiser(status: DenoiserStatus): void {
        this.denoiserStatus = status;
        if (status === "failed") logger.warn("Noise suppression stopped working; the microphone is sent without it");
        if (status === "overloaded") logger.warn("Noise suppression could not keep up and was turned off");
        this.onDenoiserStatus?.(status);
    }

    public async restart(options: ProcessorOptions): Promise<void> {
        await this.init(options);
    }

    /**
     * Connects the system's playback to this microphone's processor while the settings ask for it to be removed,
     * and lets go of it when they no longer do. Without a playback reference, as on the web or macOS, the microphone
     * works as before.
     */
    private updatePlayback(): void {
        if (!this.config.cancelPlayback) {
            this.releasePlayback();
            return;
        }
        const { context, processor } = this;
        if (!context || !processor || this.playback || this.playbackPending) return;
        const ticket = ++this.playbackTicket;
        this.playbackPending = true;
        capturePlaybackReference()
            .then((stream) => {
                if (ticket !== this.playbackTicket) {
                    for (const track of stream?.getTracks() ?? []) track.stop();
                    return;
                }
                this.playbackPending = false;
                if (!stream) return;
                const source = context.createMediaStreamSource(stream);
                source.connect(processor, 0, 1);
                this.playback = { stream, source };
            })
            .catch((error) => {
                if (ticket === this.playbackTicket) this.playbackPending = false;
                logger.warn("Could not capture the system's playback; other applications' sound is not removed", error);
            });
    }

    /** Disconnects and stops the playback reference, including one still being captured. */
    private releasePlayback(): void {
        ++this.playbackTicket;
        this.playbackPending = false;
        if (!this.playback) return;
        this.playback.source.disconnect();
        for (const track of this.playback.stream.getTracks()) track.stop();
        this.playback = undefined;
    }

    /**
     * Takes this microphone's graph apart.
     *
     * @param keep - Whether the call is done with a working graph, which then goes back to the root for the next call
     *     (see {@link PreparedMicrophoneGraph.fromCall}). Otherwise only its context goes back (see SPARE_CONTEXT_MS).
     */
    private closeGraph(keep = false): void {
        this.releasePlayback();
        this.releaseCapture?.();
        this.releaseCapture = undefined;
        this.stopWatchingInput?.();
        this.stopWatchingInput = undefined;
        this.inputMuted = this.inputEnded = this.inputSilent = false;
        this.updateInputProblem();
        const { context, processor } = this;
        const kept = keep && !this.crashed && context && processor && context.state !== "closed" && this.returnGraph;
        if (processor) {
            processor.port.onmessage = null;
            processor.onprocessorerror = null;
            if (!kept) {
                processor.port.postMessage({ stop: true });
                processor.port.close();
            }
        }
        this.source?.disconnect();
        processor?.disconnect();
        this.processedTrack?.stop();
        if (kept) {
            // Silent until the next call claims it and sends its own state.
            processor.port.postMessage({ ...this.state, shortcutMuted: true });
            kept(PreparedMicrophoneGraph.fromCall(context, processor, this.denoiserStatus), this.hasDenoiser);
        } else if (context && this.returnContext) this.returnContext(context);
        else context?.close().catch((error) => logger.debug("Could not close microphone processing", error));
        this.context = this.source = this.processor = this.destination = this.processedTrack = undefined;
        this.hasDenoiser = this.crashed = false;
        this.denoiserStatus = undefined;
    }

    public async destroy(): Promise<void> {
        ++this.generation;
        this.clearPrepared();
        this.preparingGraph?.close();
        this.closeGraph(true);
        for (const child of this.children) await child.destroy();
        this.children.clear();
        this.onDestroyed?.();
    }
}
