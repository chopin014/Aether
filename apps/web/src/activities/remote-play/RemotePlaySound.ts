import { logger } from "matrix-js-sdk/src/logger";

import MediaDeviceHandler from "../../MediaDeviceHandler";
import SettingsStore from "../../settings/SettingsStore";

/** How loud the game is set to in the call, as its share's sound control shows it. */
export interface SoundLevel {
    /** 0 to 1; louder settings play at 1 here. */
    readonly volume: number;
    readonly muted: boolean;
}

const FULL: SoundLevel = { volume: 1, muted: false };

/**
 * Plays a game's sound that comes straight from its host, the way the call plays the share's own sound: at the level
 * set on the share and the speaker volume, silent while deafened by the person or by the server, and on the chosen
 * speakers. Nothing else is in the way of it, so it plays as soon as it arrives.
 */
export class RemotePlaySound {
    private audio: HTMLAudioElement | null = null;
    private stream: MediaStream | null = null;
    private level: SoundLevel = FULL;
    private readonly watchers: string[];
    private disposed = false;

    /**
     * @param serverDeafened - whether a moderator deafened this person in the call; {@link refresh} after it changes.
     */
    public constructor(private readonly serverDeafened: () => boolean = () => false) {
        this.watchers = [
            SettingsStore.watchSetting("desktopDeafened", null, this.apply),
            SettingsStore.watchSetting("webrtc_audiooutput", null, this.apply),
            SettingsStore.watchSetting("desktopSpeakerVolume", null, this.apply),
        ];
    }

    /** Looks again at whether the server deafened this person. */
    public refresh(): void {
        this.apply();
    }

    /** Plays this sound, replacing the one playing; null stops it. */
    public play(stream: MediaStream | null): void {
        if (stream === this.stream) return;
        this.stream = stream;
        this.apply();
    }

    public setLevel(level: SoundLevel): void {
        if (level.volume === this.level.volume && level.muted === this.level.muted) return;
        this.level = level;
        this.apply();
    }

    /** Whether a sound is playing here, even if silenced. */
    public get playing(): boolean {
        return this.stream !== null;
    }

    private readonly apply = (): void => {
        if (this.disposed) return;
        const stream = this.stream;
        if (!stream) {
            if (this.audio) {
                this.audio.pause();
                this.audio.srcObject = null;
            }
            return;
        }
        const audio = (this.audio ??= document.createElement("audio"));
        // The speaker volume turns every call sound down or up, as it does voices; an element plays at most 100%.
        const speaker = Math.max(0, SettingsStore.getValue("desktopSpeakerVolume") ?? 100) / 100;
        audio.volume = Math.min(1, Math.max(0, this.level.volume * speaker));
        audio.muted = this.level.muted || !!SettingsStore.getValue("desktopDeafened") || this.serverDeafened();
        const output = MediaDeviceHandler.getAudioOutput() ?? "";
        if (audio.setSinkId && audio.sinkId !== output) {
            audio.setSinkId(output).catch((error) => logger.warn("Remote play: game sound speakers not set", error));
        }
        if (audio.srcObject !== stream) {
            audio.srcObject = stream;
            audio.play()?.catch((error) => logger.warn("Remote play: game sound did not start", error));
        }
    };

    public dispose(): void {
        if (this.disposed) return;
        this.play(null);
        this.disposed = true;
        for (const ref of this.watchers) SettingsStore.unwatchSetting(ref);
        this.audio = null;
    }
}
