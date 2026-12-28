import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import type {
    AetherMediaVolumeController,
    AetherScreenShareMediaItem,
} from "../../components/views/voip/AetherCallPresentationTypes";

/** What a {@link StreamWatching} tells its listeners. */
export enum StreamWatchingEvent {
    /** The call's streams changed, or which of them the user watches. */
    Changed = "changed",
    /** A watched stream should be brought into view on the call stage, by its {@link streamKey}. */
    Focus = "focus",
    /** The user stopped watching a stream, by its {@link streamKey}. */
    Stopped = "stopped",
}

interface StreamWatchingEventHandlerMap {
    [StreamWatchingEvent.Changed]: () => void;
    [StreamWatchingEvent.Focus]: (key: string) => void;
    [StreamWatchingEvent.Stopped]: (key: string) => void;
}

/**
 * How long a watched stream may be gone before the user stops watching it. A sharer who changes what they share, or
 * whose share restarts, keeps their viewers; a stream that really ended is let go.
 */
export const STREAM_RETURN_GRACE_MS = 10_000;

/** How long a request to watch someone's stream waits for the stream to show up, such as while joining the call. */
export const WATCH_REQUEST_TIMEOUT_MS = 60_000;

/** The stream of a sharing device: its media identity, or the user ID for this device's own share. */
export function streamKey(stream: Pick<AetherScreenShareMediaItem, "identity" | "userId">): string {
    return stream.identity ?? stream.userId;
}

/**
 * Which of a call's screen shares the user watches. Watching is separate from being in the call, as in Discord: a
 * stream someone else starts is offered, not shown, until the user chooses to watch it, and they can stop watching it
 * while staying in the call. This device's own share is always shown to it.
 *
 * The call stage reports the streams it shows (see {@link setStreams}); the floating stream window and the voice
 * channel's menus read and change what is watched from here, so every view of the call agrees. The sound of a stream
 * the user does not watch is muted here too, and given back as it was when they watch it again.
 */
export class StreamWatching extends TypedEventEmitter<StreamWatchingEvent, StreamWatchingEventHandlerMap> {
    private _streams: readonly AetherScreenShareMediaItem[] = [];
    /** The stage that last reported streams, until it goes away. */
    private reporter: object | null = null;
    /** The watched streams, by key, the one most recently chosen last. */
    private watched: string[] = [];
    /** People whose stream the user asked to watch before it was there, with when the request lapses. */
    private readonly requests = new Map<string, number>();
    /** Watched streams that went away, and the timers that stop watching them unless they come back. */
    private readonly gone = new Map<string, ReturnType<typeof setTimeout>>();
    /** Every key the stream whose game the user plays can have; none while they play none. */
    private played: readonly string[] = [];
    /** Streams whose sound was muted here because the user does not watch them, by key. */
    private readonly silenced = new Set<string>();
    /**
     * Whether each volume controller's sound is muted, once it was told to change. The engine gives out a new
     * controller with each change, so a controller's `muted` is only what it was when the controller was made.
     */
    private readonly mutedSince = new WeakMap<AetherMediaVolumeController, boolean>();

    /** Whether a call stage reports the call's streams, so that watching them works. */
    public get presented(): boolean {
        return this.reporter !== null;
    }

    /** Every screen share in the call, as the stage last reported them. */
    public get streams(): readonly AetherScreenShareMediaItem[] {
        return this._streams;
    }

    /** Whether the user sees this stream: it is their own, or one they chose to watch. */
    public isWatching(stream: AetherScreenShareMediaItem): boolean {
        return stream.local || this.watched.includes(streamKey(stream));
    }

    /** The stream the user most recently chose to watch, of those someone else shares now, if any. */
    public get watchedStream(): AetherScreenShareMediaItem | null {
        for (let index = this.watched.length - 1; index >= 0; index--) {
            const stream = this._streams.find((s) => !s.local && streamKey(s) === this.watched[index]);
            if (stream) return stream;
        }
        return null;
    }

    /**
     * Takes the streams a call stage shows. A requested stream that has arrived is watched; a watched one that is gone
     * is let go once it has been gone for {@link STREAM_RETURN_GRACE_MS}.
     *
     * @param reporter - The stage reporting them: only it can take its report back, see {@link stopReporting}.
     * @param streams - The call's screen shares.
     */
    public setStreams(reporter: object, streams: readonly AetherScreenShareMediaItem[]): void {
        this.reporter = reporter;
        this._streams = streams;
        const now = Date.now();
        const arrived: string[] = [];
        for (const stream of streams) {
            if (stream.local) continue;
            const until = this.requests.get(stream.userId);
            if (until === undefined) continue;
            this.requests.delete(stream.userId);
            if (until < now) continue;
            this.add(streamKey(stream));
            arrived.push(streamKey(stream));
        }
        this.trackGone();
        this.applySound();
        this.emit(StreamWatchingEvent.Changed);
        // A stream the user asked to watch is brought into view once it is there.
        for (const key of arrived) this.emit(StreamWatchingEvent.Focus, key);
    }

    /** The stage that reported streams went away: until another reports, the call shows none. */
    public stopReporting(reporter: object): void {
        if (this.reporter !== reporter) return;
        this.reporter = null;
        this._streams = [];
        this.trackGone();
        this.emit(StreamWatchingEvent.Changed);
    }

    /** Starts watching a stream, and asks the stage to bring it into view. */
    public watch(key: string): void {
        this.add(key);
        this.trackGone();
        this.applySound();
        this.emit(StreamWatchingEvent.Changed);
        this.emit(StreamWatchingEvent.Focus, key);
    }

    /** Stops watching a stream: the user stays in the call, and the stream is offered again. */
    public stopWatching(key: string): void {
        if (!this.watched.includes(key)) return;
        this.watched = this.watched.filter((watched) => watched !== key);
        this.clearGone(key);
        this.applySound();
        this.emit(StreamWatchingEvent.Stopped, key);
        this.emit(StreamWatchingEvent.Changed);
    }

    /**
     * Says which stream's game the user plays, or none. The stream stays watched however long it is gone, such as
     * while the sharer's connection drops, since the game may outlast that, and also when it comes back under another
     * of its keys.
     *
     * @param keys - Every key the stream can have: a device may have several media identities. Empty for none.
     */
    public setPlayed(keys: readonly string[]): void {
        if (keys.length === this.played.length && keys.every((key) => this.played.includes(key))) return;
        this.played = keys;
        this.trackGone();
        this.applySound();
        this.emit(StreamWatchingEvent.Changed);
    }

    /**
     * Watches someone's stream: now if the call shows it, or as soon as it does, such as once the user has joined the
     * call to watch it. A request lapses after {@link WATCH_REQUEST_TIMEOUT_MS}.
     */
    public requestWatch(userId: string): void {
        const stream = this._streams.find((s) => !s.local && s.userId === userId);
        if (stream) {
            this.watch(streamKey(stream));
            return;
        }
        this.requests.set(userId, Date.now() + WATCH_REQUEST_TIMEOUT_MS);
    }

    /** Asks the stage to bring a watched stream into view, as when the user goes back to the call from elsewhere. */
    public focus(key: string): void {
        this.emit(StreamWatchingEvent.Focus, key);
    }

    /** Forgets everything, as when the user leaves the call: the next call starts watching nothing. */
    public reset(): void {
        for (const timer of this.gone.values()) clearTimeout(timer);
        this.gone.clear();
        this.requests.clear();
        this.watched = [];
        this.played = [];
        this._streams = [];
        this.silenced.clear();
        this.reporter = null;
        this.emit(StreamWatchingEvent.Changed);
    }

    /** Whether a stream's sound is muted now, counting what its controller was told since it was made. */
    public isMuted(volume: AetherMediaVolumeController): boolean {
        return this.mutedSince.get(volume) ?? volume.muted;
    }

    /** Mutes or unmutes a stream's sound, so that {@link isMuted} stays true to it. */
    public toggleMuted(volume: AetherMediaVolumeController): void {
        const muted = this.isMuted(volume);
        volume.toggleMuted();
        this.mutedSince.set(volume, !muted);
    }

    /**
     * Sets how loud a stream's sound is, so that {@link isMuted} stays true to it: the engine counts a stream at no
     * volume as muted, and any other volume as heard, so turning a muted stream up unmutes it.
     *
     * @param volume - The stream's sound.
     * @param level - The new volume, as a scalar multiplier.
     */
    public setVolume(volume: AetherMediaVolumeController, level: number): void {
        volume.setVolume(level);
        this.mutedSince.set(volume, level <= 0);
    }

    /**
     * Mutes the sound of each stream the user does not watch, and unmutes a stream muted that way once they watch it
     * again. A stream the user muted themselves stays muted.
     */
    private applySound(): void {
        for (const stream of this._streams) {
            const volume = stream.streamAudioVolume;
            if (stream.local || !volume) continue;
            const key = streamKey(stream);
            const muted = this.isMuted(volume);
            if (!this.isWatching(stream)) {
                if (!muted) {
                    this.toggleMuted(volume);
                    this.silenced.add(key);
                }
            } else if (this.silenced.delete(key) && muted) {
                this.toggleMuted(volume);
            }
        }
    }

    private add(key: string): void {
        this.watched = [...this.watched.filter((watched) => watched !== key), key];
        this.clearGone(key);
    }

    /** Starts the grace period of each watched stream that is gone, and ends it for each that is back. */
    private trackGone(): void {
        const shown = new Set(this._streams.filter((s) => !s.local).map(streamKey));
        const back = this.played.find((key) => shown.has(key));
        const before = this.watched.find((key) => this.played.includes(key));
        if (back && before && back !== before && !shown.has(before)) {
            this.watched = [...new Set(this.watched.map((key) => (key === before ? back : key)))];
            this.clearGone(before);
        }
        for (const key of this.watched) {
            if (shown.has(key) || this.played.includes(key)) {
                this.clearGone(key);
            } else if (!this.gone.has(key)) {
                this.gone.set(
                    key,
                    setTimeout(() => {
                        this.gone.delete(key);
                        this.stopWatching(key);
                    }, STREAM_RETURN_GRACE_MS),
                );
            }
        }
    }

    private clearGone(key: string): void {
        const timer = this.gone.get(key);
        if (timer === undefined) return;
        clearTimeout(timer);
        this.gone.delete(key);
    }
}
