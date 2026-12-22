// A stand-in for the call engine's sound of one stream, shared by the stream watching tests.

import { vi } from "vitest";

import type { AetherMediaVolumeController } from "../../components/views/voip/AetherCallPresentationTypes";

/**
 * A stream's sound as the call engine keeps it. The engine counts the sound as muted while its volume is 0: muting
 * sets the volume to 0, unmuting gives back the last volume chosen, and choosing any other volume hears it again.
 * Each controller the engine gives out holds the volume and muted state from when it was made.
 */
export class EngineSound {
    /** The volume the sound plays at now; 0 while muted. */
    public volume: number;
    /** The volume unmuting goes back to. */
    private chosen: number;

    public constructor(volume = 1) {
        this.volume = volume;
        this.chosen = volume === 0 ? 1 : volume;
    }

    public get muted(): boolean {
        return this.volume === 0;
    }

    public controller(): AetherMediaVolumeController {
        return {
            volume: this.volume,
            muted: this.muted,
            setVolume: vi.fn<(volume: number) => void>((volume) => {
                const clamped = Math.min(2, Math.max(0, volume));
                this.volume = clamped;
                if (clamped !== 0) this.chosen = clamped;
            }),
            toggleMuted: vi.fn<() => void>(() => {
                this.volume = this.volume === 0 ? this.chosen : 0;
            }),
        };
    }
}
