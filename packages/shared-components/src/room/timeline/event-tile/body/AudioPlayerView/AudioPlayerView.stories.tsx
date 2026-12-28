/*
 * Copyright 2025 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import React, { type JSX } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import { AudioPlayerView, type AudioPlayerViewActions, type AudioPlayerViewSnapshot } from "./AudioPlayerView";
import { useMockedViewModel } from "../../../../../core/viewmodel";
import { withViewDocs } from "../../../../../../.storybook/withViewDocs";

type AudioPlayerProps = AudioPlayerViewSnapshot & AudioPlayerViewActions;
const AudioPlayerViewWrapperImpl = ({
    togglePlay,
    onKeyDown,
    onSeekbarChange,
    download,
    ...rest
}: AudioPlayerProps): JSX.Element => {
    const vm = useMockedViewModel(rest, {
        togglePlay,
        onKeyDown,
        onSeekbarChange,
        download,
    });
    return <AudioPlayerView vm={vm} />;
};
const AudioPlayerViewWrapper = withViewDocs(AudioPlayerViewWrapperImpl, AudioPlayerView);

const meta = {
    title: "Timeline/Timeline Body/AudioPlayerView",
    component: AudioPlayerViewWrapper,
    tags: ["autodocs"],
    argTypes: {
        playbackState: {
            options: ["stopped", "playing", "paused", "decoding"],
            control: { type: "select" },
        },
    },
    args: {
        mediaName: "Sample Audio",
        durationSeconds: 300,
        playedSeconds: 120,
        percentComplete: 30,
        playbackState: "stopped",
        sizeBytes: 3500,
        error: false,
        togglePlay: fn(),
        onKeyDown: fn(),
        onSeekbarChange: fn(),
        download: fn(),
        downloadState: "idle",
    },
} satisfies Meta<typeof AudioPlayerViewWrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const NoMediaName: Story = {
    args: {
        mediaName: undefined,
    },
};

export const NoSize: Story = {
    args: {
        sizeBytes: undefined,
    },
};

export const HasError: Story = {
    args: {
        error: true,
    },
};

const heights = [5, 9, 14, 8, 18, 22, 12, 16, 9, 20, 14, 7, 11, 19, 22, 15, 8, 12, 17, 10, 6, 13, 21, 16, 9, 14, 8, 5];

export const WithWaveform: Story = {
    args: {
        mediaName: "Trilha_v3.mp3",
        playbackState: "playing",
        durationSeconds: 128,
        playedSeconds: 42,
        percentComplete: 33,
        waveform: [...heights, 11, 17, 12, 7, 10, 15, 8, 5, 9, 6, 4].map((height) => height / 22),
    },
};

export const DownloadFailed: Story = { args: { ...WithWaveform.args, downloadState: "failed" } };
