/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import {
    DirectShareDialogView,
    type DirectShareDialogViewActions,
    type DirectShareDialogViewSnapshot,
} from "./DirectShareDialogView";
import { useMockedViewModel } from "../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../.storybook/withViewDocs";

type Props = DirectShareDialogViewSnapshot & DirectShareDialogViewActions;

const WrapperImpl = ({ confirm, cancel, ...snapshot }: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, { confirm, cancel });
    return <DirectShareDialogView vm={vm} />;
};

const Wrapper = withViewDocs(WrapperImpl, DirectShareDialogView);

const meta = {
    title: "Room/DirectShareDialogView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        mode: "send",
        items: [{ name: "Create: Above and Beyond 1.4", kind: "folder", size: 1.21 * 1024 * 1024 * 1024 }],
        serverLimit: null,
        confirm: fn(),
        cancel: fn(),
    },
} satisfies Meta<typeof Wrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SendFolder: Story = {};

export const SendTooBig: Story = {
    args: { items: [{ name: "world-backup.zip", kind: "file", size: 2.4 * 1024 * 1024 * 1024 }], serverLimit: 10e6 },
};

export const Download: Story = { args: { mode: "download", items: [], sharerName: "Gabriel" } };

export const Explain: Story = { args: { mode: "explain", items: [] } };
