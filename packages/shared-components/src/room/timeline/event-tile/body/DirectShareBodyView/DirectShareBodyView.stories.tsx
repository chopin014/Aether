/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import {
    DirectShareBodyView,
    type DirectShareBodyViewActions,
    type DirectShareBodyViewSnapshot,
} from "./DirectShareBodyView";
import { useMockedViewModel } from "../../../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../../../.storybook/withViewDocs";

type Props = DirectShareBodyViewSnapshot & DirectShareBodyViewActions;

const WrapperImpl = ({
    download,
    pause,
    resume,
    cancel,
    retry,
    open,
    showInFolder,
    stopSharing,
    explain,
    ...snapshot
}: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, {
        download,
        pause,
        resume,
        cancel,
        retry,
        open,
        showInFolder,
        stopSharing,
        explain,
    });
    return <DirectShareBodyView vm={vm} />;
};

const Wrapper = withViewDocs(WrapperImpl, DirectShareBodyView);

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

const meta = {
    title: "Timeline/Timeline Body/DirectShareBodyView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        name: "Create: Above and Beyond 1.4",
        kind: "folder",
        size: 1.21 * GB,
        fileCount: 312,
        mine: false,
        sharerName: "Gabriel",
        peopleWithIt: 0,
        helping: false,
        state: { kind: "ready" },
        download: fn(),
        pause: fn(),
        resume: fn(),
        cancel: fn(),
        retry: fn(),
        open: fn(),
        showInFolder: fn(),
        stopSharing: fn(),
        explain: fn(),
    },
} satisfies Meta<typeof Wrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {};

export const ReadyZip: Story = {
    args: { name: "modpack-1.4.zip", kind: "file", fileCount: 1, peopleWithIt: 2 },
};

export const Connecting: Story = { args: { state: { kind: "connecting" } } };

export const Waiting: Story = { args: { state: { kind: "waiting" } } };

export const Unreachable: Story = { args: { state: { kind: "unreachable" } } };

export const Downloading: Story = {
    args: {
        state: {
            kind: "downloading",
            done: 0.41 * GB,
            rate: 12.4 * MB,
            eta: 68,
            sources: ["Gabriel"],
            localNetwork: false,
        },
    },
};

export const DownloadingFromSeveralAtHome: Story = {
    args: {
        state: {
            kind: "downloading",
            done: 0.83 * GB,
            rate: 94 * MB,
            eta: 4,
            sources: ["Gabriel", "Ana", "Bia"],
            localNetwork: true,
        },
    },
};

export const Paused: Story = { args: { state: { kind: "paused", done: 0.41 * GB } } };

export const Checking: Story = { args: { state: { kind: "checking" } } };

export const Complete: Story = { args: { helping: true, state: { kind: "complete", uploading: 0 } } };

export const CompleteAndSharing: Story = {
    args: { helping: true, state: { kind: "complete", uploading: 2 } },
};

export const Sharing: Story = {
    args: { mine: true, sharerName: "You", state: { kind: "sharing", downloading: 0, rate: 0 } },
};

export const SharingToPeople: Story = {
    args: { mine: true, peopleWithIt: 3, state: { kind: "sharing", downloading: 2, rate: 8.1 * MB } },
};

export const StoppedByThem: Story = { args: { state: { kind: "stopped" } } };

export const ChangedByThem: Story = { args: { state: { kind: "changed" } } };

export const ChangedHere: Story = { args: { mine: true, state: { kind: "changed" } } };

export const NoSpace: Story = { args: { state: { kind: "no_space", needed: 1.21 * GB, free: 0.8 * GB } } };

export const Failed: Story = { args: { state: { kind: "error" } } };

export const WebApp: Story = { args: { state: { kind: "unsupported" } } };
