/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CAPTURE_LINGER_MS } from "./lingerCapture";
import {
    MicrophoneProcessor,
    PREPARED_GRAPH_MS,
    REPREPARE_AFTER_LEAVE_MS,
    SPARE_CONTEXT_MS,
} from "./MicrophoneProcessor";
import { loadMicrophoneGateWorklet } from "./microphoneGateWorkletFactory";
import { loadDenoiserModule } from "./denoiser/loadDenoiserModule";
import { INAUDIBLE_LEVEL } from "./keepRealtimeClock";
import { capturePlaybackReference } from "./DesktopAudioCapture";

vi.mock("./microphoneGateWorkletFactory", () => ({ loadMicrophoneGateWorklet: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./denoiser/loadDenoiserModule", () => ({ loadDenoiserModule: vi.fn() }));
vi.mock("./DesktopAudioCapture", () => ({ capturePlaybackReference: vi.fn() }));

interface FakeContext {
    options: AudioContextOptions;
    state: AudioContextState;
    source: { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
    createMediaStreamSource: ReturnType<typeof vi.fn>;
    outputTrack: { stop: ReturnType<typeof vi.fn>; enabled: boolean };
    destination: object;
    clockSource: { offset: { value: number }; connect: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn> };
    close: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    suspend: ReturnType<typeof vi.fn>;
}

/** Stands in for LiveKit's shared context, which the processor must leave alone. */
const sharedContext = {} as AudioContext;

describe("MicrophoneProcessor", () => {
    let nodes: Array<{
        port: { postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; onmessage: unknown };
        connect: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
        onprocessorerror?: () => void;
        options: AudioWorkletNodeOptions;
    }>;
    let contexts: FakeContext[];
    const config = { volume: 1, threshold: null, pushToTalk: false } as const;
    /** A captured microphone that the test can mute, unmute or disconnect as the system would. */
    const track = (): MediaStreamTrack =>
        Object.assign(new EventTarget(), {
            id: "mic",
            enabled: true,
            muted: false,
            readyState: "live",
        }) as unknown as MediaStreamTrack;
    const denoiserModule = { compiled: true } as unknown as WebAssembly.Module;
    const init = (processor: MicrophoneProcessor, input = track()): Promise<void> =>
        processor.init({ kind: "audio", track: input, audioContext: sharedContext });

    beforeEach(() => {
        vi.mocked(loadMicrophoneGateWorklet).mockReset().mockResolvedValue(undefined);
        vi.mocked(loadDenoiserModule).mockReset().mockResolvedValue(denoiserModule);
        vi.mocked(capturePlaybackReference).mockReset().mockResolvedValue(null);
        nodes = [];
        contexts = [];
        vi.stubGlobal(
            "AudioContext",
            class implements FakeContext {
                public state: AudioContextState = "running";
                public source = { connect: vi.fn(), disconnect: vi.fn() };
                public outputTrack = { stop: vi.fn(), enabled: true };
                public destination = {};
                public clockSource = { offset: { value: 0 }, connect: vi.fn(), start: vi.fn() };
                public createConstantSource = vi.fn().mockReturnValue(this.clockSource);
                public close = vi.fn(async () => {
                    this.state = "closed";
                });
                public suspend = vi.fn(async () => {
                    this.state = "suspended";
                });
                public resume = vi.fn(async () => {
                    this.state = "running";
                });
                public createMediaStreamSource = vi.fn().mockReturnValue(this.source);
                public createMediaStreamDestination = vi
                    .fn()
                    .mockReturnValue({ stream: { getAudioTracks: () => [this.outputTrack] } });
                public constructor(public readonly options: AudioContextOptions) {
                    contexts.push(this);
                }
            },
        );
        vi.stubGlobal(
            "MediaStream",
            class {
                public constructor(public readonly tracks: MediaStreamTrack[]) {}
            },
        );
        vi.stubGlobal(
            "AudioWorkletNode",
            class {
                public port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null };
                public connect = vi.fn();
                public disconnect = vi.fn();
                public constructor(
                    _context: AudioContext,
                    _name: string,
                    public options: AudioWorkletNodeOptions,
                ) {
                    nodes.push(this);
                }
            },
        );
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("loads the audio-thread module before connecting capture, with the current hold state", async () => {
        const processor = new MicrophoneProcessor({ ...config, pushToTalk: true });
        processor.setPushToTalkActive(true);
        processor.setShortcutMuted(true);
        await init(processor);
        // A context of its own at the model's rate, so the call's playback never waits for the microphone.
        expect(contexts).toHaveLength(1);
        expect(contexts[0].options).toEqual({ sampleRate: 48000, latencyHint: "interactive" });
        expect(loadMicrophoneGateWorklet).toHaveBeenCalledWith(contexts[0]);
        expect(loadDenoiserModule).not.toHaveBeenCalled();
        expect(nodes[0].options.processorOptions).toEqual({
            config: { ...config, pushToTalk: true },
            pushToTalkActive: true,
            shortcutMuted: true,
            denoiserModule: undefined,
        });
        expect(contexts[0].source.connect).toHaveBeenCalledWith(nodes[0]);
        expect(processor.processedTrack).toBe(contexts[0].outputTrack);
    });

    it("keeps the graph's context on the audio device clock, although nothing reaches the speakers", async () => {
        await init(new MicrophoneProcessor(config));
        expect(contexts[0].clockSource.offset.value).toBe(INAUDIBLE_LEVEL);
        expect(contexts[0].clockSource.connect).toHaveBeenCalledWith(contexts[0].destination);
        expect(contexts[0].clockSource.start).toHaveBeenCalledOnce();
    });

    it("starts noise suppression with the graph when it is wanted", async () => {
        const processor = new MicrophoneProcessor({ ...config, noiseSuppression: 80, voiceDetection: true });
        await init(processor);
        expect(nodes[0].options.processorOptions).toEqual(expect.objectContaining({ denoiserModule }));
    });

    it("sends noise suppression to a running graph once it is turned on", async () => {
        const processor = new MicrophoneProcessor(config);
        await init(processor);
        processor.setConfig({ ...config, noiseSuppression: 100 });
        await vi.waitFor(() => expect(nodes[0].port.postMessage).toHaveBeenCalledWith({ denoiserModule }));
        nodes[0].port.postMessage.mockClear();
        processor.setConfig({ ...config, noiseSuppression: 50 });
        await Promise.resolve();
        expect(nodes[0].port.postMessage).not.toHaveBeenCalledWith({ denoiserModule });
    });

    it("keeps the microphone working without noise suppression when it cannot be loaded", async () => {
        vi.mocked(loadDenoiserModule).mockRejectedValue(new Error("offline"));
        const processor = new MicrophoneProcessor({ ...config, noiseSuppression: 100 });
        processor.onDenoiserStatus = vi.fn();
        await init(processor);
        expect(processor.onDenoiserStatus).toHaveBeenCalledWith("failed");
        expect(nodes[0].options.processorOptions).toEqual(expect.objectContaining({ denoiserModule: undefined }));
        expect(processor.processedTrack).toBe(contexts[0].outputTrack);
    });

    it("passes on what the audio thread reports about noise suppression, from every connection", async () => {
        const root = new MicrophoneProcessor({ ...config, noiseSuppression: 100 });
        root.onDenoiserStatus = vi.fn();
        await init(root.createProcessor());
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { denoiser: "overloaded" } });
        expect(root.onDenoiserStatus).toHaveBeenCalledWith("overloaded");
    });

    it("sends complete state updates to every independent connection", async () => {
        const root = new MicrophoneProcessor(config);
        const a = root.createProcessor();
        const b = root.createProcessor();
        await init(a);
        await init(b);
        root.setPushToTalkActive(true);
        root.setShortcutMuted(true);
        root.setConfig({ ...config, volume: 0 });
        for (const node of nodes)
            expect(node.port.postMessage).toHaveBeenLastCalledWith({
                config: { ...config, volume: 0 },
                pushToTalkActive: true,
                shortcutMuted: true,
            });
        await a.destroy();
        const count = nodes[0].port.postMessage.mock.calls.length;
        root.setShortcutMuted(false);
        expect(nodes[0].port.postMessage).toHaveBeenCalledTimes(count);
        expect(nodes[1].port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ shortcutMuted: false }));
    });

    it("reports the audio thread meter without reading microphone samples on the UI thread", async () => {
        const processor = new MicrophoneProcessor(config);
        processor.onLevel = vi.fn();
        await init(processor);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { level: -35, open: true, threshold: -48 } });
        expect(processor.onLevel).toHaveBeenCalledWith(-35, true, -48);
        expect(nodes[0].port.postMessage).toHaveBeenCalledWith({ reportLevel: true });
    });

    it("disables the meter for calls and follows changes to the meter subscription", async () => {
        const processor = new MicrophoneProcessor(config);
        await init(processor);
        expect(nodes[0].port.postMessage).toHaveBeenCalledWith({ reportLevel: false });
        processor.onLevel = vi.fn();
        expect(nodes[0].port.postMessage).toHaveBeenLastCalledWith({ reportLevel: true });
        processor.onLevel = undefined;
        expect(nodes[0].port.postMessage).toHaveBeenLastCalledWith({ reportLevel: false });
    });

    it("fails initialization instead of returning an unprocessed microphone", async () => {
        vi.mocked(loadMicrophoneGateWorklet).mockRejectedValue(new Error("module blocked"));
        const processor = new MicrophoneProcessor(config);
        await expect(init(processor)).rejects.toThrow("module blocked");
        expect(processor.processedTrack).toBeUndefined();
        expect(nodes).toHaveLength(0);
        expect(contexts[0].close).toHaveBeenCalled();
    });

    it("cannot finish initialization after disposal", async () => {
        let resolve!: () => void;
        vi.mocked(loadMicrophoneGateWorklet).mockReturnValue(
            new Promise<void>((r) => {
                resolve = r;
            }),
        );
        const processor = new MicrophoneProcessor(config);
        const pending = init(processor);
        await processor.destroy();
        resolve();
        await expect(pending).rejects.toThrow("cancelled");
        expect(processor.processedTrack).toBeUndefined();
    });

    it("silences both the processed output and source on a worklet crash", async () => {
        const input = track();
        const processor = new MicrophoneProcessor(config);
        await init(processor, input);
        nodes[0].onprocessorerror!();
        expect(contexts[0].outputTrack.enabled).toBe(false);
        expect(input.enabled).toBe(false);
    });

    it("restarts one graph without stopping another connection, then disposes all children", async () => {
        const root = new MicrophoneProcessor(config);
        const a = root.createProcessor();
        const b = root.createProcessor();
        await init(a);
        await init(b);
        const [first, second] = contexts;
        await a.restart({ kind: "audio", track: track(), audioContext: sharedContext });
        expect(first.outputTrack.stop).toHaveBeenCalledOnce();
        expect(first.close).toHaveBeenCalledOnce();
        expect(second.outputTrack.stop).not.toHaveBeenCalled();
        await root.destroy();
        expect(second.outputTrack.stop).toHaveBeenCalledOnce();
        expect(second.close).toHaveBeenCalledOnce();
        expect(nodes[0].port.onmessage).toBeNull();
        expect(nodes[0].port.close).toHaveBeenCalled();
        await expect(root.destroy()).resolves.toBeUndefined();
    });
    const ready = async (count = 1): Promise<void> => {
        await vi.waitFor(() => {
            expect(nodes).toHaveLength(count);
            expect(nodes.at(-1)?.port.onmessage).toBeTypeOf("function");
        });
        (nodes.at(-1)!.port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await Promise.resolve();
        await Promise.resolve();
    };

    it("prepares without capturing and gives only one connection the suspended graph", async () => {
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await ready();
        expect(contexts[0].suspend).toHaveBeenCalledOnce();
        expect(contexts[0].source.connect).not.toHaveBeenCalled();
        expect(nodes[0].options.processorOptions.shortcutMuted).toBe(true);
        root.setShortcutMuted(true);
        const a = root.createProcessor();
        await init(a);
        expect(contexts).toHaveLength(1);
        expect(contexts[0].resume).toHaveBeenCalledOnce();
        expect(nodes[0].port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ shortcutMuted: true }));
        expect(nodes[0].port.postMessage.mock.invocationCallOrder[0]).toBeLessThan(
            contexts[0].source.connect.mock.invocationCallOrder[0],
        );
        await init(root.createProcessor());
        expect(contexts).toHaveLength(2);
        root.clearPrepared();
        await root.destroy();
    });

    it("discards an incompatible prepared model and prepares the new settings", async () => {
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await ready();
        root.setConfig({ ...config, noiseSuppression: 80 });
        expect(contexts[0].close).toHaveBeenCalledOnce();
        await ready(2);
        const child = root.createProcessor();
        await init(child);
        expect(nodes[1].options.processorOptions.denoiserModule).toBe(denoiserModule);
        root.clearPrepared();
        await root.destroy();
    });

    it.each([
        ["turned on", config, { ...config, noiseSuppression: 80 }, denoiserModule],
        ["turned off", { ...config, noiseSuppression: 80 }, config, undefined],
    ])(
        "builds a fresh graph when noise suppression is %s while a claimed graph is still preparing",
        async (_, before, after, expectedModule) => {
            const root = new MicrophoneProcessor(before);
            root.prepare();
            await vi.waitFor(() => expect(nodes).toHaveLength(1));
            const child = root.createProcessor();
            const pending = init(child);
            root.setConfig(after);
            (nodes[0].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
            await pending;

            expect(contexts[0].close).toHaveBeenCalled();
            expect(nodes).toHaveLength(2);
            expect(nodes[1].options.processorOptions.denoiserModule).toBe(expectedModule);
            expect(contexts[1].source.connect).toHaveBeenCalledWith(nodes[1]);
            root.clearPrepared();
            await root.destroy();
        },
    );

    it("cancels preparation during model loading and during the worklet handshake", async () => {
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await vi.waitFor(() => expect(nodes).toHaveLength(1));
        const child = root.createProcessor();
        const pending = init(child);
        root.clearPrepared();
        await child.destroy();
        await expect(pending).rejects.toThrow("cancelled");
        expect(contexts[0].close).toHaveBeenCalledOnce();
        expect(contexts[0].source.connect).not.toHaveBeenCalled();
    });

    it("expires unused graphs, and gives the next call the graph of the call that ended", async () => {
        vi.useFakeTimers();
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(PREPARED_GRAPH_MS - 1);
        expect(contexts[0].close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(contexts[0].close).toHaveBeenCalledOnce();
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        (nodes[1].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await vi.advanceTimersByTimeAsync(0);
        const child = root.createProcessor();
        await init(child);
        await child.destroy();
        await vi.advanceTimersByTimeAsync(REPREPARE_AFTER_LEAVE_MS);
        // Nothing is built after the call: building a graph breaks up whatever plays, such as the leave cue.
        expect(contexts).toHaveLength(2);
        expect(nodes).toHaveLength(2);
        expect(contexts[1].close).not.toHaveBeenCalled();
        // The call's processor keeps running, silent, rather than stopping.
        expect(nodes[1].port.postMessage).not.toHaveBeenCalledWith({ stop: true });
        expect(nodes[1].port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ shortcutMuted: true }));
        const next = root.createProcessor();
        await init(next);
        expect(contexts[1].source.connect).toHaveBeenLastCalledWith(nodes[1]);
        expect(nodes).toHaveLength(2);
        expect(loadMicrophoneGateWorklet).toHaveBeenCalledTimes(2);
        await next.destroy();
        root.clearPrepared();
        await root.destroy();
        expect(contexts[1].close).toHaveBeenCalledOnce();
    });

    it("builds nothing when someone points at a voice channel right after leaving, nor when they rejoin", async () => {
        vi.useFakeTimers();
        const root = new MicrophoneProcessor({ ...config, noiseSuppression: 80 });
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await vi.advanceTimersByTimeAsync(0);
        const child = root.createProcessor();
        await init(child);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { denoiser: "active" } });
        await child.destroy();
        // Pointing at a channel to rejoin while the leave cue plays.
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        root.onDenoiserStatus = vi.fn();
        const rejoin = root.createProcessor();
        await init(rejoin);
        expect(nodes).toHaveLength(1);
        expect(contexts).toHaveLength(1);
        expect(loadDenoiserModule).toHaveBeenCalledOnce();
        expect(contexts[0].source.connect).toHaveBeenLastCalledWith(nodes[0]);
        // The rejoin learns that the graph it took already runs noise suppression.
        expect(root.onDenoiserStatus).toHaveBeenCalledWith("active");
        await rejoin.destroy();
        root.clearPrepared();
        await root.destroy();
    });

    it("builds the next graph after the leave cue when the call's graph broke", async () => {
        vi.useFakeTimers();
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await vi.advanceTimersByTimeAsync(0);
        const child = root.createProcessor();
        await init(child);
        nodes[0].onprocessorerror!();
        await child.destroy();
        expect(nodes[0].port.postMessage).toHaveBeenCalledWith({ stop: true });
        await vi.advanceTimersByTimeAsync(REPREPARE_AFTER_LEAVE_MS - 1);
        expect(nodes).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        // Built afresh, in the call's context: nothing opened on the device.
        expect(nodes).toHaveLength(2);
        expect(contexts).toHaveLength(1);
        root.clearPrepared();
        await root.destroy();
    });

    it("takes back its own graph when its microphone restarts, as after switching devices", async () => {
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await ready();
        const child = root.createProcessor();
        await init(child);
        await child.restart({ kind: "audio", track: track(), audioContext: sharedContext });
        expect(nodes).toHaveLength(1);
        expect(contexts).toHaveLength(1);
        expect(contexts[0].source.connect).toHaveBeenCalledTimes(2);
        expect(child.processedTrack).toBe(contexts[0].outputTrack);
        await child.destroy();
        root.clearPrepared();
        await root.destroy();
    });

    it("builds a quick rejoin in the last call's context, and keeps that context only for a while", async () => {
        vi.useFakeTimers();
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await vi.advanceTimersByTimeAsync(0);
        const first = root.createProcessor();
        await init(first);
        const callContext = contexts[0];
        await first.destroy();
        // Rejoined before the next graph was prepared.
        const second = root.createProcessor();
        await init(second);
        expect(contexts).toHaveLength(1);
        expect(callContext.close).not.toHaveBeenCalled();
        // One inaudible clock source per context, however many calls it carries.
        expect(callContext.clockSource.start).toHaveBeenCalledOnce();
        await second.destroy();
        root.clearPrepared();
        expect(callContext.close).toHaveBeenCalledOnce();
        await root.destroy();
    });

    it("closes a kept context nobody used within its time", async () => {
        vi.useFakeTimers();
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await vi.advanceTimersByTimeAsync(0);
        const child = root.createProcessor();
        await init(child);
        await child.destroy();
        // Preparation would take the context; this account no longer prepares calls but stays signed in.
        root.prepare = (): void => {};
        await vi.advanceTimersByTimeAsync(SPARE_CONTEXT_MS - 1);
        expect(contexts[0].close).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(contexts[0].close).toHaveBeenCalledOnce();
        root.clearPrepared();
        await root.destroy();
    });

    it("does not prepare the next graph when the account leaves before the call's device is released", async () => {
        vi.useFakeTimers();
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await vi.advanceTimersByTimeAsync(0);
        (nodes[0].port.onmessage as (event: unknown) => void)({ data: { ready: true } });
        await vi.advanceTimersByTimeAsync(0);
        const child = root.createProcessor();
        await init(child);
        await child.destroy();
        root.clearPrepared();
        await vi.advanceTimersByTimeAsync(REPREPARE_AFTER_LEAVE_MS);
        expect(contexts).toHaveLength(1);
        await root.destroy();
    });
    it("keeps a released microphone's capture open, silently, until its leave cue has played", async () => {
        vi.useFakeTimers();
        const clone = { enabled: true, stop: vi.fn() };
        const captured = Object.assign(track(), { clone: vi.fn(() => clone) });
        const root = new MicrophoneProcessor(config);
        const child = root.createProcessor();
        await init(child, captured);
        expect(captured.clone).toHaveBeenCalledOnce();
        expect(clone.enabled).toBe(false);
        await child.destroy();
        expect(clone.stop).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(CAPTURE_LINGER_MS);
        expect(clone.stop).toHaveBeenCalledOnce();
        await root.destroy();
    });
    it("rebuilds a graph that crashes while prepared instead of publishing a silent track", async () => {
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await ready();
        nodes[0].onprocessorerror!();
        await init(root.createProcessor());
        expect(contexts[0].close).toHaveBeenCalledOnce();
        expect(contexts[1].source.connect).toHaveBeenCalledWith(nodes[1]);
        root.clearPrepared();
        await root.destroy();
    });

    it("times out a stalled preparation and still joins with a fresh graph", async () => {
        vi.useFakeTimers();
        const root = new MicrophoneProcessor(config);
        root.prepare();
        await vi.advanceTimersByTimeAsync(10001);
        expect(contexts[0].close).toHaveBeenCalledOnce();
        await init(root.createProcessor());
        expect(contexts[1].source.connect).toHaveBeenCalledWith(nodes[1]);
        root.clearPrepared();
        await root.destroy();
    });
    describe("with the system's playback as a reference", () => {
        const playback = (): MediaStream & { stop: ReturnType<typeof vi.fn> } => {
            const stop = vi.fn();
            return { stop, getTracks: () => [{ stop }] } as unknown as MediaStream & { stop: typeof stop };
        };
        const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

        it("feeds the playback to the processor's second input while echo cancellation is on", async () => {
            const stream = playback();
            vi.mocked(capturePlaybackReference).mockResolvedValue(stream);
            await init(new MicrophoneProcessor({ ...config, cancelPlayback: true }));
            await settle();
            expect(nodes[0].options.numberOfInputs).toBe(2);
            expect(capturePlaybackReference).toHaveBeenCalledOnce();
            expect(contexts[0].createMediaStreamSource).toHaveBeenCalledWith(stream);
            expect(contexts[0].source.connect).toHaveBeenCalledWith(nodes[0], 0, 1);
        });

        it("leaves the playback alone while echo cancellation is off", async () => {
            await init(new MicrophoneProcessor({ ...config, cancelPlayback: false }));
            await settle();
            expect(capturePlaybackReference).not.toHaveBeenCalled();
            expect(contexts[0].source.connect).not.toHaveBeenCalledWith(nodes[0], 0, 1);
        });

        it("lets go of the playback when echo cancellation is turned off, and takes it again when back on", async () => {
            const first = playback();
            const second = playback();
            vi.mocked(capturePlaybackReference).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
            const root = new MicrophoneProcessor({ ...config, cancelPlayback: true });
            await init(root.createProcessor());
            await settle();

            root.setConfig({ ...config, cancelPlayback: false });
            expect(first.stop).toHaveBeenCalled();
            expect(contexts[0].source.disconnect).toHaveBeenCalled();

            root.setConfig({ ...config, cancelPlayback: true });
            await settle();
            expect(capturePlaybackReference).toHaveBeenCalledTimes(2);
            expect(second.stop).not.toHaveBeenCalled();
        });

        it("stops the playback when the call ends", async () => {
            const stream = playback();
            vi.mocked(capturePlaybackReference).mockResolvedValue(stream);
            const processor = new MicrophoneProcessor({ ...config, cancelPlayback: true });
            await init(processor);
            await settle();
            await processor.destroy();
            expect(stream.stop).toHaveBeenCalled();
        });

        it("stops a playback capture that only arrives after the call ended", async () => {
            const stream = playback();
            let deliver!: (value: MediaStream) => void;
            vi.mocked(capturePlaybackReference).mockReturnValue(new Promise((resolve) => (deliver = resolve)));
            const processor = new MicrophoneProcessor({ ...config, cancelPlayback: true });
            await init(processor);
            await processor.destroy();
            deliver(stream);
            await settle();
            expect(stream.stop).toHaveBeenCalled();
            expect(contexts[0].source.connect).not.toHaveBeenCalledWith(nodes[0], 0, 1);
        });

        it("keeps the microphone working when the playback cannot be captured", async () => {
            vi.mocked(capturePlaybackReference).mockRejectedValue(new Error("not supported"));
            const processor = new MicrophoneProcessor({ ...config, cancelPlayback: true });
            await init(processor);
            await settle();
            expect(processor.processedTrack).toBe(contexts[0].outputTrack);
            expect(contexts[0].source.connect).toHaveBeenCalledWith(nodes[0]);
        });
    });

    describe("input problems", () => {
        /** Changes what the system reports about a captured microphone, and tells its listeners. */
        const report = (input: MediaStreamTrack, change: Partial<MediaStreamTrack>, event: string): void => {
            Object.assign(input, change);
            input.dispatchEvent(new Event(event));
        };
        /** Sends a message from a graph's audio thread to the page. */
        const fromAudioThread = (index: number, data: unknown): void =>
            (nodes[index].port.onmessage as (event: { data: unknown }) => void)({ data });

        it("reports a microphone the system mutes, as a headset's mute switch does, until it is unmuted", async () => {
            const root = new MicrophoneProcessor(config);
            const listener = vi.fn();
            root.onInputProblem(listener);
            const input = track();
            await init(root.createProcessor(), input);
            expect(root.inputProblem).toBeNull();

            report(input, { muted: true }, "mute");
            expect(root.inputProblem).toBe("muted");
            expect(listener).toHaveBeenLastCalledWith("muted");

            report(input, { muted: false }, "unmute");
            expect(root.inputProblem).toBeNull();
            expect(listener).toHaveBeenLastCalledWith(null);
            expect(listener).toHaveBeenCalledTimes(2);
            await root.destroy();
        });

        it("reports a microphone that delivers no sound, or is disconnected", async () => {
            const root = new MicrophoneProcessor(config);
            const input = track();
            await init(root.createProcessor(), input);

            fromAudioThread(0, { inputSilent: true });
            expect(root.inputProblem).toBe("no_input");
            fromAudioThread(0, { inputSilent: false });
            expect(root.inputProblem).toBeNull();

            report(input, { readyState: "ended" }, "ended");
            expect(root.inputProblem).toBe("no_input");
            await root.destroy();
        });

        it("reports a muted microphone already muted when the call captures it", async () => {
            const root = new MicrophoneProcessor(config);
            await init(root.createProcessor(), Object.assign(track(), { muted: true }));
            expect(root.inputProblem).toBe("muted");
            await root.destroy();
        });

        it("clears the problem when the call moves to another microphone or ends", async () => {
            const root = new MicrophoneProcessor(config);
            const listener = vi.fn();
            root.onInputProblem(listener);
            const child = root.createProcessor();
            const unplugged = track();
            await init(child, unplugged);
            report(unplugged, { readyState: "ended" }, "ended");
            expect(root.inputProblem).toBe("no_input");

            // LiveKit restarts the processor with the device it moved to.
            await child.restart({ kind: "audio", track: track(), audioContext: sharedContext });
            expect(root.inputProblem).toBeNull();
            // The old track no longer counts.
            report(unplugged, { muted: true }, "mute");
            expect(root.inputProblem).toBeNull();

            fromAudioThread(1, { inputSilent: true });
            expect(root.inputProblem).toBe("no_input");
            await child.destroy();
            expect(root.inputProblem).toBeNull();
            expect(listener).toHaveBeenLastCalledWith(null);
            await root.destroy();
        });

        it("ignores reports from a graph that has been replaced", async () => {
            const root = new MicrophoneProcessor(config);
            const child = root.createProcessor();
            await init(child);
            const replaced = nodes[0].port.onmessage as (event: { data: unknown }) => void;
            await child.restart({ kind: "audio", track: track(), audioContext: sharedContext });
            replaced({ data: { inputSilent: true } });
            expect(root.inputProblem).toBeNull();
            await root.destroy();
        });

        it("tells the system's mute apart from silence when connections report both", async () => {
            const root = new MicrophoneProcessor(config);
            const muted = track();
            await init(root.createProcessor());
            await init(root.createProcessor(), muted);
            fromAudioThread(0, { inputSilent: true });
            report(muted, { muted: true }, "mute");
            expect(root.inputProblem).toBe("muted");
            await root.destroy();
        });

        it("stops calling a listener that was removed", async () => {
            const root = new MicrophoneProcessor(config);
            const listener = vi.fn();
            root.onInputProblem(listener)();
            const input = track();
            await init(root.createProcessor(), input);
            report(input, { muted: true }, "mute");
            expect(listener).not.toHaveBeenCalled();
            await root.destroy();
        });
    });
});
