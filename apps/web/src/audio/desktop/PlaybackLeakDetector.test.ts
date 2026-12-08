/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { PlaybackLeakDetector } from "./PlaybackLeakDetector";

const RATE = 48000;
const BLOCK = 128;
const LEAK_DELAY_MS = 80;
/** One step of the detector's loudness history, in milliseconds. */
const STEP_MS = (4 * BLOCK * 1000) / RATE;

/** A deterministic pseudo-random generator, so that every run hears the same signals. */
function random(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32;
    };
}

/** Music-like playback: noise around `levelDb` whose loudness jumps by up to 10 dB either way every 100 ms. */
function playback(seconds: number, levelDb: number): { signal: Float32Array; loudness: Float32Array } {
    const next = random(7);
    const signal = new Float32Array(seconds * RATE);
    const loudness = new Float32Array(signal.length);
    let gain = 1;
    for (let i = 0; i < signal.length; i++) {
        if (i % (RATE / 10) === 0) gain = 10 ** ((levelDb + (next() * 20 - 10)) / 20);
        loudness[i] = gain;
        signal[i] = gain * (next() * 2 - 1) * Math.sqrt(3);
    }
    return { signal, loudness };
}

/**
 * What a headset leaks of `played` into its microphone: later, duller, about 50 dB down, and growing faster than
 * the playback as the leak measured on a real headset did. A faint noise floor stands in for the muted microphone.
 */
function leakOf(played: { signal: Float32Array; loudness: Float32Array }): Float32Array {
    const delay = (LEAK_DELAY_MS * RATE) / 1000;
    const next = random(11);
    const leak = new Float32Array(played.signal.length);
    let dull = 0;
    for (let i = 0; i < leak.length; i++) {
        const source = i >= delay ? played.signal[i - delay] : 0;
        const loudness = i >= delay ? played.loudness[i - delay] : 0;
        dull += 0.3 * (source - dull);
        const growth = (loudness / 10 ** (-20 / 20)) ** 0.75;
        leak[i] = dull * 10 ** (-50 / 20) * growth + (next() * 2 - 1) * 10 ** (-110 / 20);
    }
    return leak;
}

/**
 * A voice-like sound: a harmonic series at `pitch` Hz spoken in syllables with short pauses, during each of the
 * `turns` (start and end in seconds), at about `levelDb` while it talks.
 */
function voice(seconds: number, turns: [number, number][], levelDb: number, pitch = 140): Float32Array {
    const out = new Float32Array(seconds * RATE);
    const amplitude = 10 ** (levelDb / 20) * 1.6;
    for (const [from, to] of turns) {
        for (let i = Math.floor(from * RATE); i < Math.min(out.length, to * RATE); i++) {
            const t = i / RATE;
            const local = t - from;
            const syllable = Math.max(0, Math.sin(2 * Math.PI * 4 * local)) * (local % 0.75 < 0.6 ? 1 : 0);
            let sample = 0;
            for (let h = 1; h <= 8; h++) sample += Math.sin(2 * Math.PI * pitch * h * t) / h;
            out[i] = amplitude * sample * syllable;
        }
    }
    return out;
}

/** A steady room noise at `levelDb`. */
function room(seconds: number, levelDb: number, seed = 13): Float32Array {
    const next = random(seed);
    const amplitude = 10 ** (levelDb / 20) * Math.sqrt(3);
    return Float32Array.from({ length: seconds * RATE }, () => (next() * 2 - 1) * amplitude);
}

const mix = (...signals: Float32Array[]): Float32Array =>
    signals[0].map((_, i) => signals.reduce((sum, signal) => sum + signal[i], 0));

/** Runs the detector over both signals and returns, per block, whether it was only the playback. */
function detect(detector: PlaybackLeakDetector, mic: Float32Array, reference: Float32Array): boolean[] {
    const flags: boolean[] = [];
    for (let i = 0; i + BLOCK <= mic.length; i += BLOCK) {
        flags.push(detector.process(mic.subarray(i, i + BLOCK), reference.subarray(i, i + BLOCK)));
    }
    return flags;
}

/** The blocks from `fromSeconds` to `toSeconds`. */
const between = <T>(flags: T[], fromSeconds: number, toSeconds: number): T[] =>
    flags.slice(Math.floor((fromSeconds * RATE) / BLOCK), Math.floor((toSeconds * RATE) / BLOCK));

const share = (flags: boolean[]): number => flags.filter(Boolean).length / flags.length;

/** The energy of each block of `signal`. */
function blockEnergy(signal: Float32Array): number[] {
    const energies: number[] = [];
    for (let i = 0; i + BLOCK <= signal.length; i += BLOCK) {
        let energy = 0;
        for (let j = i; j < i + BLOCK; j++) energy += signal[j] * signal[j];
        energies.push(energy);
    }
    return energies;
}

describe("PlaybackLeakDetector", () => {
    it("finds how late the playback reaches the microphone", () => {
        const played = playback(4, -20);
        const detector = new PlaybackLeakDetector(RATE);
        detect(detector, leakOf(played), played.signal);
        expect(detector.delaySteps).not.toBeNull();
        expect(Math.abs(detector.delaySteps! * STEP_MS - LEAK_DELAY_MS)).toBeLessThan(2 * STEP_MS);
    });

    it("takes a leak that grows faster than the playback for the playback alone", () => {
        const played = playback(8, -20);
        const flags = detect(new PlaybackLeakDetector(RATE), leakOf(played), played.signal);
        expect(share(between(flags, 4, 8))).toBeGreaterThan(0.99);
    });

    it("trusts the playback only after the microphone has followed it for a while", () => {
        const played = playback(8, -20);
        const flags = detect(new PlaybackLeakDetector(RATE), leakOf(played), played.signal);
        expect(share(between(flags, 0, 2))).toBe(0);
    });

    it("never takes a voice talking over the playback for the playback, from its first syllable", () => {
        const played = playback(10, -20);
        const speech = voice(10, [[5, 10]], -30);
        const mic = mix(leakOf(played), speech);
        const flags = detect(new PlaybackLeakDetector(RATE), mic, played.signal);
        // Before anyone talks, the leak is recognised.
        expect(share(between(flags, 4, 5))).toBeGreaterThan(0.99);
        // Every block where the voice is well above the leak and within 20 dB of its speaking level is let
        // through, the first ones of each word included.
        const voiceEnergy = blockEnergy(speech);
        const leakEnergy = blockEnergy(leakOf(played));
        const audible = BLOCK * 10 ** (-50 / 10);
        const voiced = flags.filter(
            (_, block) => voiceEnergy[block] > audible && voiceEnergy[block] > 10 * leakEnergy[block],
        );
        expect(voiced.length).toBeGreaterThan(500);
        expect(voiced.some(Boolean)).toBe(false);
    });

    it("never trusts a playback that does not reach the microphone", () => {
        const played = playback(8, -20);
        const mic = mix(voice(8, [[0, 8]], -40), room(8, -60));
        const flags = detect(new PlaybackLeakDetector(RATE), mic, played.signal);
        expect(flags.some(Boolean)).toBe(false);
    });

    it("is not fooled by two people taking turns in a call", () => {
        // The other person's voice is the playback; the microphone hears only its own speaker and the room. Each
        // replies 150 to 350 ms after the other stops, which lines their loudness up at a delay by chance.
        const next = random(5);
        const seconds = 60;
        const mine: [number, number][] = [];
        const theirs: [number, number][] = [];
        for (let t = 0.5, me = false; t < seconds - 1; me = !me) {
            const length = 1 + next() * 3;
            (me ? mine : theirs).push([t, Math.min(seconds, t + length)]);
            t += length + 0.15 + next() * 0.2;
        }
        const mic = mix(voice(seconds, mine, -30), room(seconds, -55));
        const reference = mix(voice(seconds, theirs, -20, 190), room(seconds, -70, 17));
        const detector = new PlaybackLeakDetector(RATE);
        const flags = detect(detector, mic, reference);
        expect(flags.some(Boolean)).toBe(false);
    });

    it("lets go of the playback once the microphone stops following it", () => {
        // A muted headset leaks for 6 s; then its microphone is switched on and hears the room and a voice.
        const played = playback(12, -20);
        const leak = leakOf(played);
        const live = mix(voice(12, [[6, 12]], -30), room(12, -50));
        const mic = leak.map((sample, i) => (i < 6 * RATE ? sample : live[i]));
        const detector = new PlaybackLeakDetector(RATE);
        detect(detector, mic, played.signal);
        expect(detector.delaySteps).toBeNull();
    });

    it("keeps what it learned while the playback pauses", () => {
        const played = playback(10, -20);
        const silent = played.signal.map((sample, i) => (i >= 6 * RATE && i < 8 * RATE ? 0 : sample));
        const pausing = { signal: silent, loudness: played.loudness };
        const flags = detect(new PlaybackLeakDetector(RATE), leakOf(pausing), silent);
        // Right after the pause, before any new judgement could trust it again, the leak is recognised.
        expect(share(between(flags, 8.2, 8.5))).toBeGreaterThan(0.99);
    });

    it("forgets everything when reset", () => {
        const played = playback(4, -20);
        const detector = new PlaybackLeakDetector(RATE);
        detect(detector, leakOf(played), played.signal);
        detector.reset();
        expect(detector.delaySteps).toBeNull();
        expect(detector.playbackOnly).toBe(false);
    });
});
