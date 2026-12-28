import type { MouseEvent } from "react";
import {
    BaseViewModel,
    type StreamPipViewModel as StreamPipViewModelInterface,
    type StreamPipViewSnapshot,
} from "@element-hq/web-shared-components";
import { type MatrixClient, RoomEvent } from "matrix-js-sdk/src/matrix";

import type {
    AetherScreenShareMediaItem,
    AetherVideoAttachmentHandle,
} from "../../components/views/voip/AetherCallPresentationTypes";
import { type ElementCall } from "../../models/Call";
import { streamKey, StreamWatchingEvent } from "../../utils/call/StreamWatching";
import { mediaFromMxc } from "../../customisations/Media";
import { getInitialLetter } from "../../Avatar";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { MAX_USER_VOLUME } from "../../audio/desktop/VoiceUserPreferences";
import { RemotePlayViewModel } from "./RemotePlayViewModel";

/** The call whose watched stream floats, and the window it floats in. */
export interface StreamPipViewModelProps {
    client: MatrixClient;
    call: ElementCall;
    /** Starts dragging the window, from a press on it. */
    onStartMoving: (event: MouseEvent) => void;
    /** Places the window again after it changed size. */
    onResize: () => void;
}

const clampPercent = (percent: number): number =>
    Number.isFinite(percent) ? Math.max(0, Math.min(MAX_USER_VOLUME * 100, Math.round(percent))) : 100;

/** How each picture straight from a game's host is shown, kept so the window does not attach it again. */
const directVideos = new WeakMap<MediaStream, AetherVideoAttachmentHandle>();

/** Shows a picture straight from a game's host in a video element, without owning or stopping it. */
function directVideo(picture: MediaStream): AetherVideoAttachmentHandle {
    let video = directVideos.get(picture);
    if (!video) {
        video = {
            attach: (element) => {
                element.srcObject = picture;
            },
            detach: (element) => {
                if (element.srcObject === picture) element.srcObject = null;
            },
        };
        directVideos.set(picture, video);
    }
    return video;
}

/**
 * The stream the user watches in a call they are in but not looking at, floating over the app: the one they most
 * recently chose to watch. It follows the call's {@link StreamWatching}, so it changes with the streams and goes when
 * the user stops watching or the stream ends.
 */
export class StreamPipViewModel
    extends BaseViewModel<StreamPipViewSnapshot, StreamPipViewModelProps>
    implements StreamPipViewModelInterface
{
    private stream: AetherScreenShareMediaItem | null;

    public constructor(props: StreamPipViewModelProps) {
        const stream = props.call.streamWatching.watchedStream;
        super(props, StreamPipViewModel.snapshotOf(props, stream));
        this.stream = stream;
        this.disposables.trackListener(props.call.streamWatching, StreamWatchingEvent.Changed, this.onStreamsChanged);
        const room = props.client.getRoom(props.call.roomId);
        if (room) this.disposables.trackListener(room, RoomEvent.Name, this.onStreamsChanged);
        // A game the user plays on can come straight from its host, which the window must show instead.
        const remotePlay = RemotePlayViewModel.of(props.call);
        if (remotePlay) this.disposables.track(remotePlay.subscribe(this.onStreamsChanged));
    }

    private static snapshotOf(
        { client, call }: StreamPipViewModelProps,
        stream: AetherScreenShareMediaItem | null,
    ): StreamPipViewSnapshot {
        const name = stream?.displayName ?? "";
        const volume = stream?.streamAudioVolume ?? null;
        // While the user plays a game shared in this stream, its picture comes straight from the host and the call
        // stops sending its own: the window shows the picture that moves.
        const direct = stream?.identity ? RemotePlayViewModel.of(call)?.directPictureOf(stream.identity) : null;
        return {
            streamerName: name,
            avatarUrl: stream?.avatarMxcUrl
                ? (mediaFromMxc(stream.avatarMxcUrl, client).getSquareThumbnailHttp(48) ?? undefined)
                : undefined,
            initialLetter: getInitialLetter(name || stream?.userId || "") || "?",
            channelName: client.getRoom(call.roomId)?.name ?? "",
            video: direct ? directVideo(direct) : stream?.videoEnabled ? stream.video : null,
            hasVolumeControl: volume !== null,
            volumePercent: volume ? clampPercent(volume.volume * 100) : 100,
            muted: volume ? call.streamWatching.isMuted(volume) : false,
        };
    }

    private readonly onStreamsChanged = (): void => {
        if (this.isDisposed) return;
        this.stream = this.props.call.streamWatching.watchedStream;
        // Gone streams leave the window as it was until it closes, rather than empty for its last moment.
        if (this.stream) this.snapshot.merge(StreamPipViewModel.snapshotOf(this.props, this.stream));
    };

    public stopWatching = (): void => {
        if (this.stream) this.props.call.streamWatching.stopWatching(streamKey(this.stream));
    };

    public returnToCall = (): void => {
        if (this.stream) this.props.call.streamWatching.focus(streamKey(this.stream));
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: this.props.call.roomId,
            view_call: true,
            metricsTrigger: "WebFloatingCallWindow",
        });
    };

    public setVolume = (percent: number): void => {
        const volume = this.stream?.streamAudioVolume;
        if (!volume) return;
        const clamped = clampPercent(percent);
        // Moving the slider up from silence is hearing the stream again: the engine unmutes it by itself.
        this.props.call.streamWatching.setVolume(volume, clamped / 100);
        this.snapshot.merge({ volumePercent: clamped, muted: this.props.call.streamWatching.isMuted(volume) });
    };

    public toggleMuted = (): void => {
        const volume = this.stream?.streamAudioVolume;
        if (!volume) return;
        this.props.call.streamWatching.toggleMuted(volume);
        this.snapshot.merge({ muted: this.props.call.streamWatching.isMuted(volume) });
    };

    public onStartMoving = (event: MouseEvent): void => this.props.onStartMoving(event);

    public onResize = (): void => this.props.onResize();
}
