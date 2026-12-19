// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MediaDeviceHandler from "../../MediaDeviceHandler";
import SettingsStore from "../../settings/SettingsStore";
import { RemotePlaySound } from "./RemotePlaySound";

describe("RemotePlaySound", () => {
    let settings: Record<string, unknown>;
    let watchers: Map<string, () => void>;
    let audio: HTMLAudioElement & { setSinkId: ReturnType<typeof vi.fn> };
    let sound: RemotePlaySound;

    beforeEach(() => {
        settings = { desktopDeafened: false };
        watchers = new Map();
        vi.spyOn(SettingsStore, "getValue").mockImplementation((name: string) => settings[name] as never);
        vi.spyOn(SettingsStore, "watchSetting").mockImplementation((name, _room, callback) => {
            watchers.set(name, () => callback(name, null, null as never, null, null));
            return name;
        });
        vi.spyOn(SettingsStore, "unwatchSetting").mockImplementation((ref) => {
            if (ref) watchers.delete(ref);
        });
        vi.spyOn(MediaDeviceHandler, "getAudioOutput").mockReturnValue("speakers");
        const create = document.createElement.bind(document);
        vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
            const element = create(tag);
            if (tag === "audio") {
                let sinkId = "";
                Object.defineProperty(element, "sinkId", { get: () => sinkId });
                audio = Object.assign(element as HTMLAudioElement, {
                    setSinkId: vi.fn(async (id: string) => {
                        sinkId = id;
                    }),
                    play: vi.fn(async () => {}),
                    pause: vi.fn(),
                });
            }
            return element;
        });
        sound = new RemotePlaySound();
    });

    afterEach(() => {
        sound.dispose();
        vi.restoreAllMocks();
    });

    const stream = new MediaStream();

    it("plays the game's sound on the chosen speakers, at the share's level", () => {
        sound.setLevel({ volume: 0.4, muted: false });
        sound.play(stream);
        expect(audio.srcObject).toBe(stream);
        expect(audio.play).toHaveBeenCalledTimes(1);
        expect(audio.volume).toBeCloseTo(0.4);
        expect(audio.muted).toBe(false);
        expect(audio.setSinkId).toHaveBeenCalledWith("speakers");
        expect(sound.playing).toBe(true);

        // Louder than full plays at full; muting the share silences it.
        sound.setLevel({ volume: 1.6, muted: false });
        expect(audio.volume).toBe(1);
        sound.setLevel({ volume: 1.6, muted: true });
        expect(audio.muted).toBe(true);
    });

    it("goes silent while deafened, and follows a change of speakers", () => {
        sound.play(stream);
        settings.desktopDeafened = true;
        watchers.get("desktopDeafened")!();
        expect(audio.muted).toBe(true);
        settings.desktopDeafened = false;
        watchers.get("desktopDeafened")!();
        expect(audio.muted).toBe(false);

        vi.mocked(MediaDeviceHandler.getAudioOutput).mockReturnValue("headset");
        watchers.get("webrtc_audiooutput")!();
        expect(audio.setSinkId).toHaveBeenLastCalledWith("headset");
    });

    it("follows the speaker volume, as voices do", () => {
        sound.setLevel({ volume: 0.8, muted: false });
        sound.play(stream);
        settings.desktopSpeakerVolume = 50;
        watchers.get("desktopSpeakerVolume")!();
        expect(audio.volume).toBeCloseTo(0.4);
        // Louder speakers still play at most full.
        settings.desktopSpeakerVolume = 200;
        watchers.get("desktopSpeakerVolume")!();
        expect(audio.volume).toBe(1);
    });

    it("goes silent while the server deafens this person", () => {
        let serverDeafened = false;
        sound.dispose();
        sound = new RemotePlaySound(() => serverDeafened);
        sound.play(stream);
        expect(audio.muted).toBe(false);
        serverDeafened = true;
        sound.refresh();
        expect(audio.muted).toBe(true);
        serverDeafened = false;
        sound.refresh();
        expect(audio.muted).toBe(false);
    });

    it("stops when the sound goes, and stops watching settings once disposed", () => {
        sound.play(stream);
        sound.play(null);
        expect(audio.srcObject).toBeNull();
        expect(audio.pause).toHaveBeenCalled();
        expect(sound.playing).toBe(false);
        sound.dispose();
        expect(watchers.size).toBe(0);
    });
});
