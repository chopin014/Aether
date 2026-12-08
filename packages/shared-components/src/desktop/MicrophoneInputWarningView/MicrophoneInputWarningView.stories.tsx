import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import {
    MicrophoneInputWarningView,
    type MicrophoneInputWarningViewActions,
    type MicrophoneInputWarningViewSnapshot,
} from "./MicrophoneInputWarningView";
import { useMockedViewModel } from "../../core/viewmodel";

function WarningStory(snapshot: MicrophoneInputWarningViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<MicrophoneInputWarningViewSnapshot, MicrophoneInputWarningViewActions>(snapshot, {
        openVoiceSettings: fn(),
        dismiss: fn(),
    });
    return <MicrophoneInputWarningView vm={vm} />;
}

const meta = {
    title: "Desktop/Voice/Microphone input warning",
    component: WarningStory,
    args: { problem: "no_input" },
} satisfies Meta<typeof WarningStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NoInput: Story = {};
export const MutedBySystem: Story = { args: { problem: "muted" } };
