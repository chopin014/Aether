/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * The few sounds of the arrival, made on the fly with Web Audio: soft bells and a breath of air, all in D minor
 * pentatonic like the landing page's theme, through one shared reverb. Nothing is downloaded. Every sound is quiet
 * and fails silently where audio cannot start.
 */

const D4 = 293.66;
const PENTATONIC = [0, 3, 5, 7, 10];

/** Frequency of a step of D minor pentatonic counted from D4 (5 steps per octave). */
const note = (step: number): number => {
    const i = ((step % 5) + 5) % 5;
    const octave = Math.floor(step / 5);
    return D4 * Math.pow(2, (PENTATONIC[i] + 12 * octave) / 12);
};

export class ArrivalSound {
    private ctx: AudioContext | null = null;
    private out: GainNode | null = null;
    private wet: AudioNode | null = null;

    private ensure(): AudioContext | null {
        if (this.ctx) return this.ctx;
        try {
            const ctx = new AudioContext({ latencyHint: "interactive" });
            const out = ctx.createGain();
            out.gain.value = 0.5;
            out.connect(ctx.destination);
            // A long, dark tail: decaying noise as the room.
            const verb = ctx.createConvolver();
            const seconds = 3.2;
            const impulse = ctx.createBuffer(2, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
            for (let c = 0; c < 2; c++) {
                const data = impulse.getChannelData(c);
                let low = 0;
                for (let i = 0; i < data.length; i++) {
                    // Lowpassed noise, so the tail is soft rather than hissy.
                    low += (Math.random() * 2 - 1 - low) * 0.18;
                    data[i] = low * Math.pow(1 - i / data.length, 2.6);
                }
            }
            verb.buffer = impulse;
            const wet = ctx.createGain();
            wet.gain.value = 0.55;
            verb.connect(wet).connect(out);
            this.ctx = ctx;
            this.out = out;
            this.wet = verb;
            return ctx;
        } catch {
            return null;
        }
    }

    /** Wakes the audio output. Desktop apps may play without a click first; browsers may refuse until one. */
    public async resume(): Promise<boolean> {
        const ctx = this.ensure();
        if (!ctx) return false;
        if (ctx.state === "suspended") {
            try {
                await ctx.resume();
            } catch {
                return false;
            }
        }
        return ctx.state === "running";
    }

    /** One soft bell. */
    private bell(step: number, at: number, gain: number, decay = 2.6): void {
        const ctx = this.ctx;
        if (!ctx || !this.out || !this.wet) return;
        const f = note(step);
        const t = ctx.currentTime + at;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(gain, t + 0.012);
        env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
        env.connect(this.out);
        env.connect(this.wet);
        // A bell is a few inharmonic partials that die away at different speeds.
        const partials: [number, number, number][] = [
            [1, 1, 1],
            [2.01, 0.32, 0.55],
            [3.02, 0.12, 0.35],
            [4.17, 0.05, 0.22],
        ];
        for (const [ratio, level, life] of partials) {
            const osc = ctx.createOscillator();
            osc.type = "sine";
            osc.frequency.value = f * ratio;
            const g = ctx.createGain();
            g.gain.setValueAtTime(level, t);
            g.gain.exponentialRampToValueAtTime(0.0001, t + decay * life);
            osc.connect(g).connect(env);
            osc.start(t);
            osc.stop(t + decay + 0.1);
        }
    }

    /** A breath of filtered air that rises and falls over `seconds`. */
    private air(seconds: number, gain: number, from = 260, peak = 1800): void {
        const ctx = this.ctx;
        if (!ctx || !this.out || !this.wet) return;
        const t = ctx.currentTime;
        const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.Q.value = 0.8;
        filter.frequency.setValueAtTime(from, t);
        filter.frequency.exponentialRampToValueAtTime(peak, t + seconds * 0.45);
        filter.frequency.exponentialRampToValueAtTime(from * 0.8, t + seconds);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(gain, t + seconds * 0.42);
        env.gain.linearRampToValueAtTime(0, t + seconds);
        src.connect(filter).connect(env);
        env.connect(this.out);
        env.connect(this.wet);
        src.start(t);
    }

    /** The sun clears the planet's edge. */
    public sunrise(): void {
        if (!this.ctx) return;
        this.bell(5, 0, 0.09, 3.4);
        this.bell(8, 0.09, 0.05, 3.0);
        this.bell(12, 0.2, 0.025, 2.6);
    }

    /** The camera starts its sweep round the planet. */
    public depart(): void {
        if (!this.ctx) return;
        this.air(2.6, 0.035);
        this.bell(2, 0.05, 0.05, 2.8);
    }

    /** A soft tick for buttons. */
    public tap(): void {
        if (!this.ctx) return;
        this.bell(10, 0, 0.018, 0.5);
    }

    /** The orbit closes: signed in. */
    public arrive(): void {
        if (!this.ctx) return;
        [5, 7, 10, 12, 15].forEach((step, i) => this.bell(step, i * 0.07, 0.06 - i * 0.008, 3.6));
    }

    /** Into the app. */
    public enter(): void {
        if (!this.ctx) return;
        this.air(1.4, 0.03, 400, 3200);
    }

    public dispose(): void {
        const ctx = this.ctx;
        this.ctx = null;
        // Let the last tails ring out before closing.
        if (ctx) window.setTimeout(() => void ctx.close().catch(() => undefined), 4000);
    }
}
