/*
 * Copyright 2025 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, {
    type ChangeEventHandler,
    type CSSProperties,
    type JSX,
    type KeyboardEvent,
    type KeyboardEventHandler,
    type MouseEventHandler,
} from "react";
import DownloadIcon from "@vector-im/compound-design-tokens/assets/web/icons/download";
import RestartIcon from "@vector-im/compound-design-tokens/assets/web/icons/restart";
import classNames from "classnames";

import { type ViewModel, useViewModel } from "../../../../../core/viewmodel";
import styles from "./AudioPlayerView.module.css";
import cardStyles from "../FileCard/FileCard.module.css";
import { FileCardIconButton, FileCardProgress, FileName } from "../FileCard";
import { PlayPauseButton } from "../../../../../audio/PlayPauseButton";
import { type PlaybackState } from "../../../../../audio/playback";
import { useI18n } from "../../../../../core/i18n/i18nContext";
import { formatBytes } from "../../../../../core/utils/FormattingUtils";
import { Clock } from "../../../../../audio/Clock";
import { SeekBar } from "../../../../../audio/SeekBar";

export interface AudioPlayerViewSnapshot {
    /**
     * The playback state of the audio player.
     */
    playbackState: PlaybackState;
    /**
     * Name of the media being played.
     * @default Fallback to "timeline|m.audio|unnamed_audio" string if not provided.
     */
    mediaName?: string;
    /**
     * Size of the audio file in bytes.
     * Hidden if not provided.
     */
    sizeBytes?: number;
    /**
     * The duration of the audio clip in seconds.
     */
    durationSeconds: number;
    /**
     * The percentage of the audio that has been played.
     * Ranges from 0 to 100.
     */
    percentComplete: number;
    /**
     * The number of seconds that have been played.
     */
    playedSeconds: number;
    /**
     * Indicates if there was an error downloading the audio.
     */
    error: boolean;
    /**
     * How loud it is from its start to its end, each part from 0 to 1.
     * Without it, a plain line stands for the audio, as for one too long to be measured.
     */
    waveform?: number[];
    /**
     * How saving the file is going. Without it, there is no button to save it.
     */
    downloadState?: "idle" | "busy" | "failed";
}

export interface AudioPlayerViewActions {
    /**
     * Handles key down events for the audio player.
     */
    onKeyDown: KeyboardEventHandler<HTMLDivElement>;
    /**
     * Toggles the play/pause state of the audio player.
     */
    togglePlay: MouseEventHandler<HTMLButtonElement>;
    /**
     * Handles changes to the seek bar.
     */
    onSeekbarChange: ChangeEventHandler<HTMLInputElement>;
    /**
     * Saves the file on this computer.
     */
    download: () => void;
}

/**
 * The view model for the audio player.
 */
export type AudioPlayerViewModel = ViewModel<AudioPlayerViewSnapshot, AudioPlayerViewActions>;

interface AudioPlayerViewProps {
    /**
     * The view model for the audio player.
     */
    vm: AudioPlayerViewModel;
}

/** How loud the audio is over time, filled up to where it is playing. */
function Waveform({ heights, percent }: { heights: number[]; percent: number }): JSX.Element {
    return (
        <span className={styles.waveform} aria-hidden>
            {heights.map((height, i) => (
                <span
                    // Its place is all that tells a bar from the others.
                    // oxlint-disable-next-line react/no-array-index-key
                    key={i}
                    data-played={(i + 0.5) / heights.length <= percent / 100 || undefined}
                    style={{ "--height": height } as CSSProperties}
                />
            ))}
        </span>
    );
}

/**
 * AudioPlayer component displays an audio player with play/pause controls, seek bar, and media information.
 * The component expects a view model that provides the current state of the audio playback,
 *
 * @example
 * ```tsx
 * <AudioPlayerView vm={audioPlayerViewModel} />
 * ```
 */
export function AudioPlayerView({ vm }: Readonly<AudioPlayerViewProps>): JSX.Element {
    const { translate: _t } = useI18n();

    const {
        playbackState,
        mediaName = _t("timeline|m.audio|unnamed_audio"),
        sizeBytes,
        durationSeconds,
        playedSeconds,
        percentComplete,
        error,
        waveform,
        downloadState,
    } = useViewModel(vm);
    const disabled = playbackState === "decoding" || error;
    const problem = error
        ? _t("timeline|m.audio|error_playing")
        : downloadState === "failed"
          ? _t("timeline|m.file|download_failed")
          : undefined;

    const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>): void => {
        // Space presses the button that has the focus, such as the one to download, and must not play as well.
        if (ev.key === " " && (ev.target as Element).closest("button")) return;
        vm.onKeyDown(ev);
    };

    // tabIndex=0 to ensure that the whole component becomes a tab stop, where we handle keyboard
    // events for accessibility
    return (
        <div
            className={classNames(cardStyles.card, styles.audioPlayer)}
            // The keys of the player work wherever in it the focus is, so it is one stop for all its controls.
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            onKeyDown={onKeyDown}
            aria-label={_t("timeline|m.audio|audio_player")}
            role="region"
        >
            <div className={cardStyles.row}>
                <PlayPauseButton
                    // Prevent tabbing into the button
                    // Keyboard navigation is handled at the region's level
                    tabIndex={-1}
                    disabled={disabled}
                    playing={playbackState === "playing"}
                    togglePlay={vm.togglePlay}
                    className={styles.play}
                />
                <div className={cardStyles.titles}>
                    <span data-testid="audio-player-name">
                        <FileName name={mediaName} />
                    </span>
                    {problem ? (
                        <div className={cardStyles.status} data-tone="critical" role="status">
                            <span className={cardStyles.statusText}>{problem}</span>
                        </div>
                    ) : (
                        <div
                            className={styles.seek}
                            data-waveform={waveform ? true : undefined}
                            data-testid="audio-player-seek"
                        >
                            {waveform && <Waveform heights={waveform} percent={percentComplete} />}
                            <SeekBar
                                tabIndex={-1}
                                disabled={disabled}
                                value={percentComplete}
                                onChange={vm.onSeekbarChange}
                            />
                        </div>
                    )}
                </div>
                <div className={styles.about}>
                    <span className={styles.clock}>
                        <Clock seconds={playedSeconds} role="timer" /> / <Clock seconds={durationSeconds} />
                    </span>
                    {!!sizeBytes && <span>{formatBytes(sizeBytes)}</span>}
                </div>
                {downloadState && (
                    <div className={cardStyles.actions}>
                        {downloadState === "busy" ? (
                            <FileCardProgress label={_t("timeline|m.file|downloading")} progress={null}>
                                <DownloadIcon />
                            </FileCardProgress>
                        ) : (
                            <FileCardIconButton
                                plain
                                label={downloadState === "failed" ? _t("action|retry") : _t("action|download")}
                                onClick={vm.download}
                            >
                                {downloadState === "failed" ? <RestartIcon /> : <DownloadIcon />}
                            </FileCardIconButton>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
