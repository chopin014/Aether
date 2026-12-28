import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import { FilesTogetherView, type FilesTogetherViewActions, type FilesTogetherViewSnapshot } from "./FilesTogetherView";
import { FileTileView } from "../FileTileView";
import { type FileCardPlace } from "../FileCard";
import { useMockedViewModel } from "../../../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../../../.storybook/withViewDocs";

type Props = FilesTogetherViewSnapshot & FilesTogetherViewActions;

function File({ name, size, place }: { name: string; size: number; place: FileCardPlace }): ReactNode {
    const vm = useMockedViewModel(
        { name, size, downloadState: "idle" as const },
        { download: fn(), open: fn(), togglePreview: fn(), askForPreview: fn() },
    );
    return <FileTileView vm={vm} place={place} />;
}

const WrapperImpl = ({ downloadAll, ...snapshot }: Props): ReactNode => {
    const last = useMockedViewModel(
        { name: "tokens.json", size: 18_400, downloadState: "idle" as const, previewOnDemand: true },
        { download: fn(), open: fn(), togglePreview: fn(), askForPreview: fn() },
    );
    const vm = useMockedViewModel(snapshot, { downloadAll });
    return (
        <>
            <File name="Capa_final.psd" size={50_400_000} place="first" />
            <File name="Roteiro.docx" size={319_000} place="middle" />
            <FileTileView vm={last} place="last" footer={<FilesTogetherView vm={vm} />} />
        </>
    );
};

const Wrapper = withViewDocs(WrapperImpl, FilesTogetherView);

const meta = {
    title: "Timeline/Timeline Body/FilesTogetherView",
    component: Wrapper,
    tags: ["autodocs"],
    args: { count: 3, size: 50_737_400, downloadAll: fn() },
} satisfies Meta<Props>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const SizeUnknown: Story = { args: { size: undefined } };

export const Downloading: Story = { args: { downloading: 2 } };

export const Failed: Story = { args: { failed: 2 } };
