import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import { FileTileView, type FileTileViewActions, type FileTileViewSnapshot } from "./FileTileView";
import { useMockedViewModel } from "../../../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../../../.storybook/withViewDocs";

type Props = FileTileViewSnapshot & FileTileViewActions;

const WrapperImpl = ({ download, open, ...snapshot }: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, { download, open });
    return <FileTileView vm={vm} />;
};

const Wrapper = withViewDocs(WrapperImpl, FileTileView);

const meta = {
    title: "Timeline/Timeline Body/FileTileView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        name: "Lojas_lote1.csv",
        size: 6200,
        downloadState: "idle",
        download: fn(),
        open: fn(),
    },
} satisfies Meta<Props>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const CanBeOpened: Story = {
    args: { name: "Contrato_assinado.pdf", size: 2_500_000, openLabel: "Open PDF" },
};

export const LongName: Story = {
    args: { name: "Relatório de vendas do segundo semestre, revisado e aprovado v12.docx", size: 319_000 },
};

export const NoExtension: Story = { args: { name: "Dockerfile", size: undefined } };

export const Downloading: Story = { args: { downloadState: "busy" } };

export const Failed: Story = { args: { downloadState: "failed" } };

/** Every kind of file, by what its icon shows. */
export const Kinds: Story = {
    render: (args) => (
        <>
            {["ods", "txt", "ts", "mp4", "mp3", "png", "pdf", "mrpack", "blend"].map((extension) => (
                <WrapperImpl key={extension} {...(args as Props)} name={`Example.${extension}`} />
            ))}
        </>
    ),
};
