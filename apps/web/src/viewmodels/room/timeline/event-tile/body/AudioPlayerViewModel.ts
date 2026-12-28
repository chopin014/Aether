/*
 * Copyright 2025 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import { type ChangeEvent, type KeyboardEvent } from "react";
import { logger } from "matrix-js-sdk/src/logger";
import {
    percentageOf,
    BaseViewModel,
    type AudioPlayerViewSnapshot,
    type AudioPlayerViewModel as AudioPlayerViewModelInterface,
} from "@element-hq/web-shared-components";

import { type Playback } from "../../../../../audio/Playback";
import { UPDATE_EVENT } from "../../../../../stores/AsyncStore";
import { getKeyBindingsManager } from "../../../../../KeyBindingsManager";
import { KeyBindingAction } from "../../../../../accessibility/KeyboardShortcuts";

/**
 * The number of seconds to skip when the user presses the left or right arrow keys.
 */
const ARROW_SKIP_SECONDS = 5;

interface Props {
    /**
     * The playback instance that manages the audio playback.
     */
    playback: Playback;
    /**
     * Optional name of the media being played.
     */
    mediaName?: string;
    /**
     * Saves the file on this computer. Without it, there is no button to.
     */
    save?: () => Promise<void>;
}

/**
 * ViewModel for the audio player, providing the current state of the audio playback.
 * It listens to updates from the Playback instance and computes a snapshot.
 */
export class AudioPlayerViewModel
    extends BaseViewModel<AudioPlayerViewSnapshot, Props>
    implements AudioPlayerViewModelInterface
{
    /**
     * Indicates if there was an error processing the audio file.
     * @private
     */
    private error = false;

    private downloadState: AudioPlayerViewSnapshot["downloadState"] = "idle";

    /**
     * Computes the snapshot of the audio player based on the current playback state.
     * This includes the media name, size in bytes, playback state, duration, percentage complete,
     * played seconds, and whether there was an error.
     * @param playback - The playback instance managing the audio playback.
     * @param mediaName - Optional name of the media being played.
     * @param error - Indicates if there was an error processing the audio file.
     * @param downloadState - How saving the file is going, if it can be saved.
     */
    private static readonly computeSnapshot = (
        playback: Playback,
        mediaName?: string,
        error = false,
        downloadState?: AudioPlayerViewSnapshot["downloadState"],
    ): AudioPlayerViewSnapshot => {
        const percentComplete = percentageOf(playback.timeSeconds, 0, playback.durationSeconds) * 100;

        return {
            mediaName,
            sizeBytes: playback.sizeBytes,
            playbackState: playback.currentState,
            durationSeconds: playback.durationSeconds,
            percentComplete,
            playedSeconds: playback.timeSeconds,
            error,
            waveform: AudioPlayerViewModel.waveformOf(playback),
            downloadState,
        };
    };

    /** How loud the audio is over time; nothing for audio too long to be measured, whose waveform is empty. */
    private static waveformOf({ waveform }: Playback): number[] | undefined {
        // Until it is measured it comes from the message, where it can be anything.
        const heights = waveform.map((height) => Math.max(0, Math.min(1, height || 0)));
        return heights.some((height) => height > 0) ? heights : undefined;
    }

    public constructor(props: Props) {
        super(
            props,
            AudioPlayerViewModel.computeSnapshot(props.playback, props.mediaName, false, props.save && "idle"),
        );
        this.disposables.trackListener(props.playback, UPDATE_EVENT, this.setSnapshot);
        // There is no unsubscribe method in SimpleObservable
        this.props.playback.clockInfo.liveData.onUpdate(this.setSnapshot);

        // Don't wait for the promise to complete - it will emit a progress update when it
        // is done, and it's not meant to take long anyhow.
        void this.preparePlayback();
    }

    /**
     * Prepares the playback by calling the prepare method on the playback instance.
     * @private
     */
    private async preparePlayback(): Promise<void> {
        try {
            await this.props.playback.prepare();
        } catch (e) {
            logger.error("Error processing audio file:", e, this.props.playback.currentState);
            this.error = true;
            this.setSnapshot();
        }
    }

    /**
     * Sets the snapshot and emits an update to subscribers.
     */
    private readonly setSnapshot = (): void => {
        const { playback, mediaName, save } = this.props;
        this.snapshot.set(
            AudioPlayerViewModel.computeSnapshot(playback, mediaName, this.error, save && this.downloadState),
        );
    };

    public onKeyDown = (ev: KeyboardEvent<HTMLDivElement>): void => {
        let handled = true;
        const action = getKeyBindingsManager().getAccessibilityAction(ev);

        switch (action) {
            case KeyBindingAction.Space:
                void this.togglePlay();
                break;
            case KeyBindingAction.ArrowLeft:
                void this.props.playback.skipTo(this.props.playback.timeSeconds - ARROW_SKIP_SECONDS);
                break;
            case KeyBindingAction.ArrowRight:
                void this.props.playback.skipTo(this.props.playback.timeSeconds + ARROW_SKIP_SECONDS);
                break;
            default:
                handled = false;
                break;
        }

        // stopPropagation() prevents the FocusComposer catch-all from triggering,
        // but we need to do it on key down instead of press (even though the user
        // interaction is typically on press).
        if (handled) {
            ev.stopPropagation();
        }
    };

    public download = (): void => {
        void this.save();
    };

    private async save(): Promise<void> {
        if (!this.props.save || this.downloadState === "busy") return;
        this.downloadState = "busy";
        this.setSnapshot();
        try {
            await this.props.save();
            this.downloadState = "idle";
        } catch (e) {
            logger.warn("Could not download an audio file", e);
            this.downloadState = "failed";
        }
        if (!this.isDisposed) this.setSnapshot();
    }

    public togglePlay = async (): Promise<void> => {
        await this.props.playback.toggle();
    };

    public onSeekbarChange = async (ev: ChangeEvent<HTMLInputElement>): Promise<void> => {
        await this.props.playback.skipTo((Number(ev.target.value) / 100) * this.props.playback.durationSeconds);
    };

    /**
     * Updates the properties of the view model and recomputes the snapshot.
     * @param newProps
     */
    public setProps(newProps: Partial<Props>): void {
        this.props = { ...this.props, ...newProps };
        this.setSnapshot();
    }
}
