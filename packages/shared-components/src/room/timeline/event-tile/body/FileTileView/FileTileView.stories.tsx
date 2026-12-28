import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import { FileTileView, type FileTileViewActions, type FileTileViewSnapshot } from "./FileTileView";
import { useMockedViewModel } from "../../../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../../../.storybook/withViewDocs";

type Props = FileTileViewSnapshot & FileTileViewActions;

const WrapperImpl = ({ download, open, togglePreview, askForPreview, ...snapshot }: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, { download, open, togglePreview, askForPreview });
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
        togglePreview: fn(),
        askForPreview: fn(),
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

export const PreviewOnDemand: Story = { args: { previewOnDemand: true } };

export const Failed: Story = { args: { downloadState: "failed" } };

const rows = [
    ["#", "Loja", "Perfil", "Observação"],
    ["1", "Loja Aurora", "@lojaaurora", "Sem preço no perfil"],
    ["2", "Casa Netuno", "@casanetuno", "Link quebrado"],
    ["3", "Polar Store", "@polarstore", "Responde rápido"],
    ["4", "Vento Sul", "@ventosul", "Entrega no mesmo dia"],
    ["5", "Maré Alta", "@marealta", "Fechada às segundas"],
    ["6", "Trilha 9", "@trilha9", "Sem estoque"],
];

export const TablePreview: Story = {
    args: {
        lineCount: 48,
        preview: { contents: { kind: "table", rows: rows.slice(0, 5) }, hasMore: true, expanded: false },
    },
};

export const TablePreviewExpanded: Story = {
    args: {
        lineCount: 1200,
        preview: {
            contents: { kind: "table", rows: [rows[0], ...Array.from({ length: 30 }, () => rows.slice(1)).flat()] },
            hasMore: true,
            expanded: true,
            cutAt: 500,
        },
    },
};

export const CodePreview: Story = {
    args: {
        name: "orbit.ts",
        size: 1230,
        lineCount: 38,
        preview: {
            contents: {
                kind: "code",
                lines: [
                    [
                        { text: "export", tone: "keyword" },
                        { text: " " },
                        { text: "function", tone: "keyword" },
                        { text: " " },
                        { text: "orbit", tone: "name" },
                        { text: "(file: SharedFile) {" },
                    ],
                    [{ text: "    " }, { text: "// Everyone who has it", tone: "comment" }],
                    [{ text: "    " }, { text: "const", tone: "keyword" }, { text: " people = file.peopleWithIt;" }],
                    [
                        { text: "    " },
                        { text: "return", tone: "keyword" },
                        { text: " people.map(" },
                        { text: '"ring"', tone: "value" },
                        { text: ");" },
                    ],
                    [{ text: "}" }],
                    [],
                    [{ text: "export", tone: "keyword" }],
                ],
            },
            hasMore: true,
            expanded: false,
        },
    },
};

export const TextPreview: Story = {
    args: {
        name: "Leia-me.txt",
        size: 240,
        lineCount: 3,
        preview: {
            contents: {
                kind: "text",
                lines: [
                    [{ text: "As cores finais estão na pasta 2." }],
                    [],
                    [
                        {
                            text: "O arquivo da capa é o que tem a data no nome; os outros são rascunhos e podem ser apagados.",
                        },
                    ],
                ],
            },
            hasMore: false,
            expanded: false,
        },
    },
};

export const PreviewOnItsWay: Story = { args: { preview: { hasMore: false, expanded: false } } };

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
