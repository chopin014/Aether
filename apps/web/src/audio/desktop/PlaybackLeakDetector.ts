/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/** Blocks of audio averaged into one point of the loudness history (about 10.7 ms at 48 kHz). */
const BLOCKS_PER_STEP = 4;
/** How much loudness history the match between microphone and playback is judged on (about 2 s). */
const HISTORY_STEPS = 188;
/** The longest delay from what is played to its leak into the microphone that is looked for (about 400 ms). */
const MAX_DELAY_STEPS = 38;
/** How often the match is judged again (about 0.5 s). */
const JUDGE_EVERY_STEPS = 47;
/** Steps either side of the delay that still count, since the delay drifts a little. */
const DELAY_SPREAD_STEPS = 2;
/** Playback quieter than this, in dB relative to full scale, counts as nothing playing. */
const PLAYING_DB = -80;
/**
 * The share of the history the playback must have been playing in before a match is judged. Only those moments are
 * compared: a call's voices pause, and silence would match anything.
 */
const MIN_PLAYING_SHARE = 0.4;
/**
 * How closely the microphone's loudness must follow the playback's before its sound is taken for nothing but the
 * playback, and below which that stops. A real headset's leak matched at 0.67 to 0.89, while a voice that had nothing
 * to do with the playback matched up to 0.36.
 */
const ENGAGE_CORRELATION = 0.6;
const RELEASE_CORRELATION = 0.45;
/**
 * How many judgements in a row must find the same delay before the playback is trusted. A real leak keeps its
 * delay, while two people taking turns can line up at some delay by chance, but rarely at the same one twice.
 */
const CONFIRMATIONS = 2;
/** The share of the moments with playback the fitted line must explain, the rest being far above it. */
const MIN_EXPLAINED_SHARE = 0.8;
/** A playback whose loudness barely changes cannot be told apart from anything else, in dB of spread. */
const MIN_PLAYBACK_SPREAD_DB = 3;
/** How the leak's loudness may follow the playback's: a headset's grew 1.7 dB for every dB of playback. */
const SLOPE_RANGE = [0.3, 3] as const;
/** How far above the predicted leak the microphone may be and still hold nothing else, in dB. */
const MARGIN_RANGE_DB = [6, 9] as const;
/**
 * How far a new fit may move the predicted leak, in dB, and still be taken for the same leak: the browser's gain
 * control moves it slowly, while sound that is not the leak, such as a voice, would lift the line at once.
 */
const MAX_DRIFT_DB = 3;
/** How quickly the microphone's loudness is followed, so that the first moment of a word is noticed. */
const MIC_SMOOTHING_MS = 8;

/**
 * Tells when the microphone holds nothing but the sound the system is playing: crosstalk inside a headset, which goes
 * on even when its microphone is muted, or speakers heard by the microphone.
 *
 * It never changes the microphone's sound; it only says which moments are the playback alone, so that the gate can
 * stay closed for them. Like an echo canceller choosing its reference, it trusts the playback only once the
 * microphone's loudness has followed it closely for a while, and lets go of it as soon as they part. Any sound the
 * playback does not explain, such as a voice, ends the judgement at once.
 */
export class PlaybackLeakDetector {
    private readonly micHistory = new Float32Array(HISTORY_STEPS);
    private readonly playbackHistory = new Float32Array(HISTORY_STEPS);
    /** The newest entry of both histories. */
    private historyIndex = 0;
    private historyLength = 0;
    private stepsSinceJudged = 0;

    /** Power summed over the step being filled. */
    private stepMicPower = 0;
    private stepPlaybackPower = 0;
    private stepSamples = 0;
    private stepBlocks = 0;

    private readonly micSmoothing: number;
    private micPower = 0;

    /** The match last judged good enough, or null while the playback is not trusted. */
    private match: Match | null = null;
    /** While the playback is not trusted: the delay the latest judgements agreed on, and how many in a row did. */
    private candidate: { delaySteps: number; confirmations: number } | null = null;
    /** While it is trusted: how many judgements in a row disagreed with it. */
    private doubts = 0;
    private _playbackOnly = false;

    /** @param sampleRate - The rate of both signals. */
    public constructor(sampleRate: number, blockLength = 128) {
        this.micSmoothing = 1 - Math.exp(-(blockLength / sampleRate) / (MIC_SMOOTHING_MS / 1000));
    }

    /** Whether the latest block held nothing but the playback. */
    public get playbackOnly(): boolean {
        return this._playbackOnly;
    }

    /** The delay from playback to microphone in steps, while the playback is trusted. For tests. */
    public get delaySteps(): number | null {
        return this.match?.delaySteps ?? null;
    }

    /**
     * Looks at one block of the microphone and what the system played at the same time.
     * @returns Whether the block holds nothing but the playback.
     */
    public process(mic: Float32Array, playback: Float32Array): boolean {
        let micEnergy = 0;
        let playbackEnergy = 0;
        for (let i = 0; i < mic.length; i++) micEnergy += mic[i] * mic[i];
        for (let i = 0; i < playback.length; i++) playbackEnergy += playback[i] * playback[i];
        const micBlockPower = micEnergy / Math.max(1, mic.length);
        this.micPower += this.micSmoothing * (micBlockPower - this.micPower);
        // A sudden rise is followed at once, so that a word never waits for the smoothing.
        if (micBlockPower > this.micPower) this.micPower = micBlockPower;

        this.stepMicPower += micEnergy;
        this.stepPlaybackPower += playbackEnergy;
        this.stepSamples += mic.length;
        if (++this.stepBlocks === BLOCKS_PER_STEP) this.finishStep();

        this._playbackOnly = this.explainedByPlayback();
        return this._playbackOnly;
    }

    /** Forgets everything learned, as when the playback is reconnected. */
    public reset(): void {
        this.historyLength = 0;
        this.stepsSinceJudged = 0;
        this.stepMicPower = this.stepPlaybackPower = this.stepSamples = this.stepBlocks = 0;
        this.micPower = 0;
        this.match = null;
        this.candidate = null;
        this.doubts = 0;
        this._playbackOnly = false;
    }

    private finishStep(): void {
        this.historyIndex = (this.historyIndex + 1) % HISTORY_STEPS;
        this.micHistory[this.historyIndex] = toDb(this.stepMicPower / this.stepSamples);
        this.playbackHistory[this.historyIndex] = toDb(this.stepPlaybackPower / this.stepSamples);
        this.historyLength = Math.min(HISTORY_STEPS, this.historyLength + 1);
        this.stepMicPower = this.stepPlaybackPower = this.stepSamples = this.stepBlocks = 0;
        if (++this.stepsSinceJudged >= JUDGE_EVERY_STEPS && this.historyLength === HISTORY_STEPS) {
            this.stepsSinceJudged = 0;
            this.judgeMatch();
        }
    }

    /** The playback's loudness `lag` steps before the newest step, in dB. */
    private playbackAt(lag: number): number {
        return this.playbackHistory[(this.historyIndex - lag + HISTORY_STEPS) % HISTORY_STEPS];
    }

    private micAt(lag: number): number {
        return this.micHistory[(this.historyIndex - lag + HISTORY_STEPS) % HISTORY_STEPS];
    }

    /**
     * Decides whether the microphone's loudness follows the playback's closely enough to trust, and how: at which
     * delay, and along which line, since a headset's leak can grow faster than the playback.
     */
    private judgeMatch(): void {
        // The microphone side covers the newest steps, compared with playback from `lag` steps earlier.
        const count = HISTORY_STEPS - MAX_DELAY_STEPS;
        let bestLag = -1;
        let bestCorrelation = -1;
        for (let lag = 0; lag <= MAX_DELAY_STEPS; lag++) {
            const correlation = this.correlationAt(lag, count);
            if (correlation !== null && correlation > bestCorrelation) {
                bestCorrelation = correlation;
                bestLag = lag;
            }
        }
        // Too little played to tell anything. The way a leak reaches the microphone does not change while the
        // playback pauses, so what was learned stays.
        if (bestLag < 0) return;
        // Between the two correlations nothing changes either way.
        if (bestCorrelation >= RELEASE_CORRELATION && bestCorrelation < ENGAGE_CORRELATION) return;
        const line = bestCorrelation >= ENGAGE_CORRELATION ? this.fitLine(bestLag, count) : null;

        if (this.match) {
            if (line && sameLeak(line, this.match)) {
                this.match = line;
                this.doubts = 0;
            } else if (++this.doubts >= CONFIRMATIONS) {
                // As many judgements as it took to trust it say otherwise: a new delay starts over as a candidate.
                this.match = null;
                this.doubts = 0;
                this.candidate = line ? { delaySteps: line.delaySteps, confirmations: 1 } : null;
            }
            return;
        }

        if (!line) {
            this.candidate = null;
            return;
        }
        const agrees = this.candidate && Math.abs(this.candidate.delaySteps - line.delaySteps) <= DELAY_SPREAD_STEPS;
        this.candidate = { delaySteps: line.delaySteps, confirmations: agrees ? this.candidate!.confirmations + 1 : 1 };
        if (this.candidate.confirmations >= CONFIRMATIONS) this.match = line;
    }

    /**
     * How closely the microphone's loudness follows the playback's `lag` steps earlier, from -1 to 1, over the moments
     * the playback was playing. Null when it played too little or too evenly to tell.
     */
    private correlationAt(lag: number, count: number): number | null {
        let n = 0;
        let micMean = 0;
        let playbackMean = 0;
        for (let t = 0; t < count; t++) {
            const playback = this.playbackAt(t + lag);
            if (playback <= PLAYING_DB) continue;
            n++;
            micMean += this.micAt(t);
            playbackMean += playback;
        }
        if (n < count * MIN_PLAYING_SHARE) return null;
        micMean /= n;
        playbackMean /= n;
        let product = 0;
        let micVariance = 0;
        let playbackVariance = 0;
        for (let t = 0; t < count; t++) {
            const playback = this.playbackAt(t + lag);
            if (playback <= PLAYING_DB) continue;
            const m = this.micAt(t) - micMean;
            const p = playback - playbackMean;
            product += m * p;
            micVariance += m * m;
            playbackVariance += p * p;
        }
        if (Math.sqrt(playbackVariance / n) < MIN_PLAYBACK_SPREAD_DB) return null;
        if (micVariance === 0) return 0;
        return product / Math.sqrt(micVariance * playbackVariance);
    }

    /**
     * Fits the microphone's loudness as a line of the playback's at the delay, leaving out the moments far above
     * the line: anything the playback does not explain, such as words, must not teach it.
     */
    private fitLine(lag: number, count: number): Match | null {
        const use = new Uint8Array(count);
        for (let t = 0; t < count; t++) use[t] = this.playbackAt(t + lag) > PLAYING_DB ? 1 : 0;
        let line = this.leastSquares(lag, use);
        if (!line) return null;
        // One pass of trimming: the points well above the line are dropped and the line is fitted again.
        let playing = 0;
        let kept = 0;
        const playbackLevels: number[] = [];
        for (let t = 0; t < count; t++) {
            if (!use[t]) continue;
            playing++;
            const playback = this.playbackAt(t + lag);
            if (this.micAt(t) - (line.slope * playback + line.offsetDb) > 2 * line.spreadDb) use[t] = 0;
            else {
                kept++;
                playbackLevels.push(playback);
            }
        }
        // A microphone that often holds much more than the line is not only hearing the playback.
        if (kept < playing * MIN_EXPLAINED_SHARE) return null;
        line = this.leastSquares(lag, use) ?? line;
        if (line.slope < SLOPE_RANGE[0] || line.slope > SLOPE_RANGE[1]) return null;
        // A leak is quieter than what leaks: a line that puts the microphone above the playback at its usual
        // loudness has matched something else.
        playbackLevels.sort((a, b) => a - b);
        const usual = playbackLevels[Math.floor(playbackLevels.length / 2)];
        if (line.slope * usual + line.offsetDb > usual) return null;
        const marginDb = Math.min(MARGIN_RANGE_DB[1], Math.max(MARGIN_RANGE_DB[0], 3 * line.spreadDb));
        return { delaySteps: lag, slope: line.slope, offsetDb: line.offsetDb, marginDb, usualDb: usual };
    }

    private leastSquares(lag: number, use: Uint8Array): { slope: number; offsetDb: number; spreadDb: number } | null {
        let n = 0;
        let sx = 0;
        let sy = 0;
        let sxx = 0;
        let sxy = 0;
        for (let t = 0; t < use.length; t++) {
            if (!use[t]) continue;
            const x = this.playbackAt(t + lag);
            const y = this.micAt(t);
            n++;
            sx += x;
            sy += y;
            sxx += x * x;
            sxy += x * y;
        }
        const denominator = n * sxx - sx * sx;
        if (n < 10 || denominator <= 0) return null;
        const slope = (n * sxy - sx * sy) / denominator;
        const offsetDb = (sy - slope * sx) / n;
        let squares = 0;
        for (let t = 0; t < use.length; t++) {
            if (!use[t]) continue;
            const residual = this.micAt(t) - (slope * this.playbackAt(t + lag) + offsetDb);
            squares += residual * residual;
        }
        return { slope, offsetDb, spreadDb: Math.sqrt(squares / n) };
    }

    /** Whether the microphone, right now, is no louder than the playback's leak could make it. */
    private explainedByPlayback(): boolean {
        const match = this.match;
        if (!match) return false;
        // The loudest playback around the delay, since the delay drifts a little, and a step further back: the leak
        // and the microphone's loudness both fade a little after the playback falls. Nothing playing explains nothing.
        let playback = -Infinity;
        const from = Math.max(0, match.delaySteps - DELAY_SPREAD_STEPS);
        const to = Math.min(MAX_DELAY_STEPS, match.delaySteps + DELAY_SPREAD_STEPS + 1);
        for (let lag = from; lag <= to; lag++) playback = Math.max(playback, this.playbackAt(lag));
        if (playback <= PLAYING_DB) return false;
        const predictedDb = match.slope * playback + match.offsetDb;
        return toDb(this.micPower) <= predictedDb + match.marginDb;
    }
}

/** How the playback reaches the microphone: at which delay, and along which line of loudness. */
interface Match {
    delaySteps: number;
    slope: number;
    offsetDb: number;
    /** How far above the line the microphone may be and still hold nothing but the leak. */
    marginDb: number;
    /** The playback's usual loudness when the line was fitted. */
    usualDb: number;
}

/**
 * Whether a new fit describes the trusted leak: at about the same delay, and predicting about the same loudness
 * over the playback's usual range.
 */
function sameLeak(fit: Match, trusted: Match): boolean {
    if (Math.abs(fit.delaySteps - trusted.delaySteps) > DELAY_SPREAD_STEPS) return false;
    for (const playback of [fit.usualDb - 10, fit.usualDb, fit.usualDb + 10]) {
        const moved = fit.slope * playback + fit.offsetDb - (trusted.slope * playback + trusted.offsetDb);
        if (Math.abs(moved) > MAX_DRIFT_DB) return false;
    }
    return true;
}

function toDb(power: number): number {
    return 10 * Math.log10(power + 1e-20);
}
