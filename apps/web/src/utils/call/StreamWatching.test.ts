import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
    AetherMediaVolumeController,
    AetherScreenShareMediaItem,
} from "../../components/views/voip/AetherCallPresentationTypes";
import {
    STREAM_RETURN_GRACE_MS,
    StreamWatching,
    StreamWatchingEvent,
    WATCH_REQUEST_TIMEOUT_MS,
    streamKey,
} from "./StreamWatching";
import { EngineSound } from "./stream-sound-mocks";

function share(
    userId: string,
    opts: { local?: boolean; identity?: string | null; volume?: AetherMediaVolumeController | null } = {},
): AetherScreenShareMediaItem {
    const local = opts.local ?? false;
    return {
        id: `share-${userId}`,
        userId,
        identity: local ? null : (opts.identity ?? `${userId}:DEVICE`),
        displayName: userId,
        local,
        videoEnabled: true,
        audioEnabled: true,
        unencryptedWarning: false,
        encryptionStatus: "okay",
        video: null,
        streamAudioVolume: opts.volume ?? null,
    };
}

describe("StreamWatching", () => {
    const stage = {};
    let watching: StreamWatching;

    beforeEach(() => {
        vi.useFakeTimers();
        watching = new StreamWatching();
    });

    afterEach(() => {
        watching.reset();
        vi.useRealTimers();
    });

    it("keys a stream by its device, or by user for this device's own share", () => {
        expect(streamKey(share("@bob:server"))).toBe("@bob:server:DEVICE");
        expect(streamKey(share("@me:server", { local: true }))).toBe("@me:server");
    });

    it("offers someone else's stream without watching it, and always shows the user's own", () => {
        const bob = share("@bob:server");
        const mine = share("@me:server", { local: true });
        watching.setStreams(stage, [bob, mine]);

        expect(watching.presented).toBe(true);
        expect(watching.isWatching(bob)).toBe(false);
        expect(watching.isWatching(mine)).toBe(true);
        expect(watching.watchedStream).toBeNull();
    });

    it("watches a stream, focuses it, and stops watching it", () => {
        const bob = share("@bob:server");
        watching.setStreams(stage, [bob]);
        const changed = vi.fn();
        const focus = vi.fn();
        watching.on(StreamWatchingEvent.Changed, changed);
        watching.on(StreamWatchingEvent.Focus, focus);

        watching.watch(streamKey(bob));
        expect(watching.isWatching(bob)).toBe(true);
        expect(watching.watchedStream).toBe(bob);
        expect(changed).toHaveBeenCalledTimes(1);
        expect(focus).toHaveBeenCalledWith(streamKey(bob));

        watching.stopWatching(streamKey(bob));
        expect(watching.isWatching(bob)).toBe(false);
        expect(watching.watchedStream).toBeNull();
        expect(changed).toHaveBeenCalledTimes(2);

        // Stopping again changes nothing.
        watching.stopWatching(streamKey(bob));
        expect(changed).toHaveBeenCalledTimes(2);
    });

    it("gives the most recently watched stream as the one to float", () => {
        const bob = share("@bob:server");
        const carol = share("@carol:server");
        watching.setStreams(stage, [bob, carol]);

        watching.watch(streamKey(bob));
        watching.watch(streamKey(carol));
        expect(watching.watchedStream).toBe(carol);

        watching.watch(streamKey(bob));
        expect(watching.watchedStream).toBe(bob);

        watching.stopWatching(streamKey(bob));
        expect(watching.watchedStream).toBe(carol);
    });

    it("keeps watching a stream that comes back within the grace period", () => {
        const bob = share("@bob:server");
        watching.setStreams(stage, [bob]);
        watching.watch(streamKey(bob));

        watching.setStreams(stage, []);
        expect(watching.watchedStream).toBeNull();
        vi.advanceTimersByTime(STREAM_RETURN_GRACE_MS - 1);

        const back = share("@bob:server");
        watching.setStreams(stage, [back]);
        vi.advanceTimersByTime(STREAM_RETURN_GRACE_MS);
        expect(watching.isWatching(back)).toBe(true);
        expect(watching.watchedStream).toBe(back);
    });

    it("stops watching a stream that stays gone past the grace period", () => {
        const bob = share("@bob:server");
        watching.setStreams(stage, [bob]);
        watching.watch(streamKey(bob));
        const changed = vi.fn();
        watching.on(StreamWatchingEvent.Changed, changed);

        watching.setStreams(stage, []);
        changed.mockClear();
        vi.advanceTimersByTime(STREAM_RETURN_GRACE_MS);
        expect(changed).toHaveBeenCalledTimes(1);

        // When they share again, it is offered, not shown.
        const again = share("@bob:server");
        watching.setStreams(stage, [again]);
        expect(watching.isWatching(again)).toBe(false);
    });

    it("watches a requested stream at once when the call shows it", () => {
        const bob = share("@bob:server");
        watching.setStreams(stage, [bob]);
        const focus = vi.fn();
        watching.on(StreamWatchingEvent.Focus, focus);

        watching.requestWatch("@bob:server");
        expect(watching.isWatching(bob)).toBe(true);
        expect(focus).toHaveBeenCalledWith(streamKey(bob));
    });

    it("watches a requested stream once it arrives, and focuses it", () => {
        const focus = vi.fn();
        watching.on(StreamWatchingEvent.Focus, focus);
        watching.requestWatch("@bob:server");
        expect(focus).not.toHaveBeenCalled();

        const bob = share("@bob:server");
        watching.setStreams(stage, [share("@carol:server"), bob]);
        expect(watching.isWatching(bob)).toBe(true);
        expect(watching.watchedStream).toBe(bob);
        expect(focus).toHaveBeenCalledWith(streamKey(bob));

        // The request is used up: a later stream from them is only offered.
        watching.stopWatching(streamKey(bob));
        watching.setStreams(stage, [bob]);
        expect(watching.isWatching(bob)).toBe(false);
    });

    it("lets a request lapse when the stream does not arrive in time", () => {
        watching.requestWatch("@bob:server");
        vi.advanceTimersByTime(WATCH_REQUEST_TIMEOUT_MS + 1);

        const bob = share("@bob:server");
        watching.setStreams(stage, [bob]);
        expect(watching.isWatching(bob)).toBe(false);
    });

    it("shows no streams once the stage that reported them goes away", () => {
        const otherStage = {};
        const bob = share("@bob:server");
        watching.setStreams(stage, [bob]);
        watching.watch(streamKey(bob));

        // Another stage's leaving does not take this stage's report back.
        watching.stopReporting(otherStage);
        expect(watching.presented).toBe(true);

        watching.stopReporting(stage);
        expect(watching.presented).toBe(false);
        expect(watching.streams).toEqual([]);
        expect(watching.watchedStream).toBeNull();
    });

    it("forgets everything on reset", () => {
        const bob = share("@bob:server");
        watching.setStreams(stage, [bob]);
        watching.watch(streamKey(bob));
        watching.requestWatch("@carol:server");

        watching.reset();
        expect(watching.presented).toBe(false);
        expect(watching.watchedStream).toBeNull();

        watching.setStreams(stage, [bob, share("@carol:server")]);
        expect(watching.watchedStream).toBeNull();
    });

    it("keeps watching a stream whose game is played, however long it is gone", () => {
        const bob = share("@bob:server");
        const stopped = vi.fn();
        watching.on(StreamWatchingEvent.Stopped, stopped);
        watching.setStreams(stage, [bob]);
        watching.watch(streamKey(bob));
        watching.setPlayed([streamKey(bob)]);
        watching.setStreams(stage, []);
        vi.advanceTimersByTime(STREAM_RETURN_GRACE_MS * 3);
        expect(watching.isWatching(bob)).toBe(true);

        // Once the game is over, the stream has its usual time to come back.
        watching.setPlayed([]);
        vi.advanceTimersByTime(STREAM_RETURN_GRACE_MS);
        expect(watching.isWatching(bob)).toBe(false);
        expect(stopped).toHaveBeenCalledExactlyOnceWith(streamKey(bob));
    });

    it("goes on watching a played stream that comes back under its device's other identity", () => {
        const sound = new EngineSound().controller();
        const before = share("@bob:server", { identity: "bob-legacy" });
        const after = share("@bob:server", { identity: "bob-derived", volume: sound });
        const stopped = vi.fn();
        watching.on(StreamWatchingEvent.Stopped, stopped);
        watching.setStreams(stage, [before]);
        watching.watch("bob-legacy");
        watching.setPlayed(["bob-derived", "bob-legacy"]);
        watching.setStreams(stage, []);
        vi.advanceTimersByTime(STREAM_RETURN_GRACE_MS * 3);

        watching.setStreams(stage, [after]);
        expect(watching.watchedStream).toBe(after);
        expect(watching.isMuted(sound)).toBe(false);
        expect(stopped).not.toHaveBeenCalled();
        // Stopping it is still the user's to do.
        watching.stopWatching("bob-derived");
        expect(watching.watchedStream).toBeNull();
        expect(stopped).toHaveBeenCalledExactlyOnceWith("bob-derived");
    });

    describe("stream sound", () => {
        it("mutes a stream the user does not watch and gives the sound back when they watch it", () => {
            const engine = new EngineSound();
            watching.setStreams(stage, [share("@bob:server", { volume: engine.controller() })]);
            expect(engine.muted).toBe(true);

            watching.watch("@bob:server:DEVICE");
            expect(engine.muted).toBe(false);

            watching.stopWatching("@bob:server:DEVICE");
            expect(engine.muted).toBe(true);
        });

        it("keeps a stream muted that the user muted themselves", () => {
            const engine = new EngineSound();
            watching.setStreams(stage, [share("@bob:server", { volume: engine.controller() })]);
            watching.watch("@bob:server:DEVICE");
            const volume = engine.controller();
            watching.setStreams(stage, [share("@bob:server", { volume })]);

            watching.toggleMuted(volume);
            expect(engine.muted).toBe(true);
            expect(watching.isMuted(volume)).toBe(true);

            watching.stopWatching("@bob:server:DEVICE");
            watching.watch("@bob:server:DEVICE");
            expect(engine.muted).toBe(true);
        });

        it("counts toggles on a controller whose muted state is from when it was made", () => {
            const engine = new EngineSound();
            const volume = engine.controller();
            expect(watching.isMuted(volume)).toBe(false);

            watching.toggleMuted(volume);
            expect(volume.muted).toBe(false);
            expect(watching.isMuted(volume)).toBe(true);

            watching.toggleMuted(volume);
            expect(watching.isMuted(volume)).toBe(false);
            expect(engine.muted).toBe(false);
        });

        it("hears a muted stream again once its volume is turned up, as the engine does", () => {
            const engine = new EngineSound();
            const volume = engine.controller();
            watching.toggleMuted(volume);
            expect(engine.muted).toBe(true);

            // Down to silence stays muted.
            watching.setVolume(volume, 0);
            expect(watching.isMuted(volume)).toBe(true);
            expect(engine.muted).toBe(true);

            watching.setVolume(volume, 1.5);
            expect(engine.volume).toBe(1.5);
            expect(watching.isMuted(volume)).toBe(false);

            // Muting again after that mutes, rather than unmuting a stream thought to be muted still.
            watching.toggleMuted(volume);
            expect(engine.muted).toBe(true);
            expect(watching.isMuted(volume)).toBe(true);
        });

        it("silences a stream turned up from mute once the user stops watching it", () => {
            const engine = new EngineSound();
            const volume = engine.controller();
            watching.setStreams(stage, [share("@bob:server", { volume })]);
            watching.watch("@bob:server:DEVICE");
            watching.toggleMuted(volume);
            watching.setVolume(volume, 0.8);

            watching.stopWatching("@bob:server:DEVICE");
            expect(engine.muted).toBe(true);
        });

        it("never touches the sound of a stream on fresh controllers more than once", () => {
            const engine = new EngineSound();
            watching.setStreams(stage, [share("@bob:server", { volume: engine.controller() })]);
            // The engine rebuilds its controllers on each change; the stream is still unwatched and still muted.
            watching.setStreams(stage, [share("@bob:server", { volume: engine.controller() })]);
            watching.setStreams(stage, [share("@bob:server", { volume: engine.controller() })]);
            expect(engine.muted).toBe(true);

            watching.watch("@bob:server:DEVICE");
            expect(engine.muted).toBe(false);
        });
    });
});
