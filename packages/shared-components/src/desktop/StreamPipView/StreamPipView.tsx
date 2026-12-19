import React, { type JSX, type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { Text } from "@vector-im/compound-web";
import {
    CloseIcon,
    ExitFullScreenIcon,
    ExpandIcon,
    FullScreenIcon,
    PopOutIcon,
    VolumeOffIcon,
    VolumeOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { MAX_PLAYBACK_VOLUME_PERCENT } from "../playbackVolume";
import { canPopOutVideo, popOutVideo } from "../DesktopCallStageView/popOutVideo";
import styles from "./StreamPipView.module.css";

/** Attaches a stream's video track without owning or stopping it. */
export interface StreamPipVideoAttachment {
    attach(element: HTMLVideoElement): void;
    detach(element: HTMLVideoElement): void;
}

/** The stream shown in the floating window. */
export interface StreamPipViewSnapshot {
    /** Who shares the stream. */
    readonly streamerName: string;
    readonly avatarUrl?: string;
    readonly initialLetter: string;
    /** The voice channel or conversation the stream is in. */
    readonly channelName: string;
    /** The stream's picture, or null while there is none yet. */
    readonly video: StreamPipVideoAttachment | null;
    /** Whether the stream has sound whose volume the user can set here. */
    readonly hasVolumeControl: boolean;
    /** The stream's playback volume, 0 to {@link MAX_PLAYBACK_VOLUME_PERCENT}. */
    readonly volumePercent: number;
    readonly muted: boolean;
}

/** What the floating window can do. */
export interface StreamPipViewActions {
    /** Stops watching the stream, which closes the window; the user stays in the call. */
    stopWatching(): void;
    /** Opens the call with the stream in view. */
    returnToCall(): void;
    setVolume(percent: number): void;
    toggleMuted(): void;
    /** A press that may start dragging the window. */
    onStartMoving(event: MouseEvent): void;
    /** The window changed size, such as once the stream's shape is known, so it is placed again. */
    onResize(): void;
}

/** The floating stream window's view model. */
export type StreamPipViewModel = ViewModel<StreamPipViewSnapshot, StreamPipViewActions>;

/** Props for {@link StreamPipView}. */
export interface StreamPipViewProps {
    vm: StreamPipViewModel;
}

/** The width of a landscape stream's window, and the height of a portrait one's. */
const LONG_SIDE = 400;
/** The narrowest and widest shapes the window takes, so an odd stream never makes it a sliver. */
const MIN_ASPECT = 9 / 16;
const MAX_ASPECT = 21 / 9;
const DEFAULT_ASPECT = 16 / 9;

/** The window's size for a stream's shape: its long side fixed, the other following the stream. */
export function streamPipSize(aspect: number): { width: number; height: number } {
    const shape = Number.isFinite(aspect) && aspect > 0 ? Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, aspect)) : 1;
    return shape >= 1
        ? { width: LONG_SIDE, height: Math.round(LONG_SIDE / shape) }
        : { width: Math.round(LONG_SIDE * shape), height: LONG_SIDE };
}

/**
 * The stream the user watches while they look at something else, floating over the app as in Discord. It shows the
 * stream alone, shaped like it, with its controls on hover: whose stream it is, stop watching, back to the call,
 * volume, a window of its own and fullscreen. Dragging it moves it; it closes when the stream ends or the user stops
 * watching.
 */
export function StreamPipView({ vm }: StreamPipViewProps): JSX.Element {
    const { translate: _t } = useI18n();
    const snapshot = useViewModel(vm);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const [aspect, setAspect] = useState(DEFAULT_ASPECT);
    const [fullscreen, setFullscreen] = useState(false);

    const { video } = snapshot;
    useEffect(() => {
        const element = videoRef.current;
        if (!element || !video) return;
        const onShape = (): void => {
            if (element.videoWidth > 0 && element.videoHeight > 0) {
                setAspect(element.videoWidth / element.videoHeight);
            }
        };
        element.addEventListener("loadedmetadata", onShape);
        element.addEventListener("resize", onShape);
        video.attach(element);
        onShape();
        return () => {
            element.removeEventListener("loadedmetadata", onShape);
            element.removeEventListener("resize", onShape);
            video.detach(element);
        };
    }, [video]);

    const size = streamPipSize(aspect);
    // The dragger keeps the window inside the app by its size: it is placed again whenever that changes.
    useEffect(() => vm.onResize(), [vm, size.width, size.height]);

    useEffect(() => {
        const doc = containerRef.current?.ownerDocument;
        if (!doc) return;
        const onChange = (): void => setFullscreen(doc.fullscreenElement === containerRef.current);
        doc.addEventListener("fullscreenchange", onChange);
        return () => doc.removeEventListener("fullscreenchange", onChange);
    }, []);

    const toggleFullscreen = useCallback((): void => {
        const element = containerRef.current;
        if (!element) return;
        if (element.ownerDocument.fullscreenElement === element) {
            void element.ownerDocument.exitFullscreen().catch(() => {});
        } else {
            void element.requestFullscreen?.().catch(() => {});
        }
    }, []);

    const volume = snapshot.muted ? 0 : snapshot.volumePercent;
    const title = _t("desktop|call_stage|stream_of_user", { name: snapshot.streamerName });
    /** Buttons act on a click; pressing one must not start dragging the window. */
    const keepPress = (event: MouseEvent): void => event.stopPropagation();

    return (
        // Dragging only needs the mouse: the window works the same wherever it is, and everything in it is reachable
        // by keyboard through its buttons.
        <div
            ref={containerRef}
            className={styles.pip}
            role="region"
            aria-label={title}
            data-testid="stream-pip"
            data-fullscreen={fullscreen || undefined}
            style={fullscreen ? undefined : { width: size.width, height: size.height }}
            onMouseDown={vm.onStartMoving}
        >
            {video ? (
                <video
                    ref={videoRef}
                    className={styles.video}
                    autoPlay
                    playsInline
                    muted
                    data-testid="stream-pip-video"
                />
            ) : (
                <div className={styles.waiting}>
                    <span className={styles.avatar} aria-hidden="true">
                        {snapshot.avatarUrl ? <img src={snapshot.avatarUrl} alt="" /> : snapshot.initialLetter}
                    </span>
                    <Text size="sm">{_t("desktop|call_stage|stream_pip_waiting")}</Text>
                </div>
            )}

            <div className={styles.top}>
                <div className={styles.identity}>
                    <span className={styles.avatar} aria-hidden="true">
                        {snapshot.avatarUrl ? <img src={snapshot.avatarUrl} alt="" /> : snapshot.initialLetter}
                    </span>
                    <div className={styles.names}>
                        <Text size="sm" weight="semibold" className={styles.name}>
                            {snapshot.streamerName}
                        </Text>
                        <Text size="xs" className={styles.channel}>
                            {snapshot.channelName}
                        </Text>
                    </div>
                    <span className={styles.live}>{_t("desktop|call_stage|live_badge")}</span>
                </div>
                <button
                    type="button"
                    className={styles.button}
                    aria-label={_t("desktop|call_stage|stop_watching")}
                    title={_t("desktop|call_stage|stop_watching")}
                    data-testid="stream-pip-stop-watching"
                    onMouseDown={keepPress}
                    onClick={vm.stopWatching}
                >
                    <CloseIcon />
                </button>
            </div>

            <div className={styles.bottom}>
                {snapshot.hasVolumeControl && (
                    <div className={styles.volume} data-muted={volume === 0 || undefined}>
                        <button
                            type="button"
                            className={styles.button}
                            aria-label={
                                snapshot.muted
                                    ? _t("desktop|call_stage|unmute_stream_audio", { name: snapshot.streamerName })
                                    : _t("desktop|call_stage|mute_stream_audio", { name: snapshot.streamerName })
                            }
                            data-testid="stream-pip-mute"
                            onMouseDown={keepPress}
                            onClick={vm.toggleMuted}
                        >
                            {volume === 0 ? <VolumeOffIcon /> : <VolumeOnIcon />}
                        </button>
                        <input
                            type="range"
                            min={0}
                            max={MAX_PLAYBACK_VOLUME_PERCENT}
                            step={1}
                            value={volume}
                            className={styles.slider}
                            style={
                                {
                                    "--stream-volume": `${(volume / MAX_PLAYBACK_VOLUME_PERCENT) * 100}%`,
                                } as React.CSSProperties
                            }
                            aria-label={_t("desktop|call_stage|stream_volume_slider_aria", {
                                name: snapshot.streamerName,
                            })}
                            data-testid="stream-pip-volume"
                            onMouseDown={keepPress}
                            onChange={(event) => vm.setVolume(Number(event.target.value))}
                        />
                    </div>
                )}
                <div className={styles.actions}>
                    {video && canPopOutVideo() && (
                        <button
                            type="button"
                            className={styles.button}
                            aria-label={_t("desktop|call_stage|pop_out_stream")}
                            title={_t("desktop|call_stage|pop_out_stream")}
                            data-testid="stream-pip-pop-out"
                            onMouseDown={keepPress}
                            onClick={() => void popOutVideo(containerRef.current)}
                        >
                            <PopOutIcon />
                        </button>
                    )}
                    <button
                        type="button"
                        className={styles.button}
                        aria-label={_t("desktop|call_stage|return_to_call")}
                        title={_t("desktop|call_stage|return_to_call")}
                        data-testid="stream-pip-return"
                        onMouseDown={keepPress}
                        onClick={vm.returnToCall}
                    >
                        <ExpandIcon />
                    </button>
                    <button
                        type="button"
                        className={styles.button}
                        aria-label={
                            fullscreen ? _t("desktop|call_stage|exit_fullscreen") : _t("desktop|call_stage|fullscreen")
                        }
                        title={
                            fullscreen ? _t("desktop|call_stage|exit_fullscreen") : _t("desktop|call_stage|fullscreen")
                        }
                        data-testid="stream-pip-fullscreen"
                        onMouseDown={keepPress}
                        onClick={toggleFullscreen}
                    >
                        {fullscreen ? <ExitFullScreenIcon /> : <FullScreenIcon />}
                    </button>
                </div>
            </div>
        </div>
    );
}
