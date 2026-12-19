import React, { type JSX } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { useMockedViewModel } from "../../core/viewmodel";
import { StreamPipView, type StreamPipViewActions, type StreamPipViewSnapshot } from "./StreamPipView";

const actions: StreamPipViewActions = {
    stopWatching: fn(),
    returnToCall: fn(),
    setVolume: fn(),
    toggleMuted: fn(),
    onStartMoving: fn(),
    onResize: fn(),
};

/** The floating window as it sits over the app, in the corner it snaps to. */
function PipStory(snapshot: StreamPipViewSnapshot): JSX.Element {
    const vm = useMockedViewModel(snapshot, actions);
    return (
        <div
            style={{
                height: "100vh",
                display: "flex",
                alignItems: "flex-end",
                justifyContent: "flex-end",
                padding: 16,
            }}
        >
            <StreamPipView vm={vm} />
        </div>
    );
}

const meta = {
    title: "Desktop/Stream window",
    component: PipStory,
    args: {
        streamerName: "Bob",
        initialLetter: "B",
        channelName: "General Voice",
        video: null,
        hasVolumeControl: true,
        volumePercent: 80,
        muted: false,
    },
} satisfies Meta<typeof PipStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The stream before its first picture arrives: whose it is stays in view. */
export const WaitingForPicture: Story = {};

/** A stream with no sound to set. */
export const NoSound: Story = { args: { hasVolumeControl: false } };

/** A stream the user muted. */
export const Muted: Story = { args: { muted: true } };
