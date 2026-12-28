import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import { UploadListView, type UploadListViewActions, type UploadListViewSnapshot } from "./UploadListView";
import { useMockedViewModel } from "../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../.storybook/withViewDocs";

type Props = UploadListViewSnapshot & UploadListViewActions;

const WrapperImpl = ({ cancel, retry, dismiss, ...snapshot }: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, { cancel, retry, dismiss });
    return <UploadListView vm={vm} />;
};

const Wrapper = withViewDocs(WrapperImpl, UploadListView);

const MB = 1024 * 1024;

const meta = {
    title: "Timeline/UploadListView",
    component: Wrapper,
    tags: ["autodocs"],
    args: { uploads: [], cancel: fn(), retry: fn(), dismiss: fn() },
} satisfies Meta<Props>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Uploading: Story = {
    args: {
        uploads: [
            { id: 1, name: "Contrato_assinado.pdf", state: { kind: "uploading", size: 2.4 * MB, done: 1.5 * MB } },
        ],
    },
};

export const Starting: Story = {
    args: {
        uploads: [{ id: 1, name: "Contrato_assinado.pdf", state: { kind: "uploading", size: 2.4 * MB, done: 0 } }],
    },
};

export const Preparing: Story = {
    args: {
        uploads: [
            {
                id: 1,
                name: "Modpack do servidor",
                folder: true,
                state: { kind: "preparing", size: 900 * MB, done: 540 * MB },
            },
        ],
    },
};

export const Failed: Story = {
    args: {
        uploads: [
            { id: 1, name: "Contrato_assinado.pdf", state: { kind: "failed", reason: "offline", canRetry: true } },
        ],
    },
};

export const TooBig: Story = {
    args: {
        uploads: [{ id: 1, name: "Gravação.mkv", state: { kind: "failed", reason: "too-big", canRetry: false } }],
    },
};

export const Several: Story = {
    args: {
        uploads: [
            { id: 1, name: "Capa_final.psd", state: { kind: "uploading", size: 48 * MB, done: 31 * MB } },
            { id: 2, name: "Roteiro.docx", state: { kind: "failed", reason: "connection", canRetry: true } },
            { id: 3, name: "tokens.json", state: { kind: "uploading", size: 18_000, done: 0 } },
        ],
    },
};
