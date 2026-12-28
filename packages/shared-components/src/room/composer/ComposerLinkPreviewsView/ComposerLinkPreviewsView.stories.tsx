import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import {
    type ComposerLinkPreviewItem,
    ComposerLinkPreviewsView,
    type ComposerLinkPreviewsViewActions,
    type ComposerLinkPreviewsViewSnapshot,
} from "./ComposerLinkPreviewsView";
import { useMockedViewModel } from "../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../.storybook/withViewDocs";
import imageFile from "../../../../static/element.png";

type Props = ComposerLinkPreviewsViewSnapshot & ComposerLinkPreviewsViewActions;

const WrapperImpl = ({ remove, ...snapshot }: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, { remove });
    return <ComposerLinkPreviewsView vm={vm} />;
};

const Wrapper = withViewDocs(WrapperImpl, ComposerLinkPreviewsView);

const page: ComposerLinkPreviewItem = {
    url: "https://example.org/design",
    domain: "example.org",
    loading: false,
    title: "Design Builder: everything your team needs to ship a brand in one afternoon",
    icon: imageFile,
    picture: { src: imageFile, width: 1200, height: 630 },
};
const loading: ComposerLinkPreviewItem = {
    url: "https://news.example.org/in-kernel-parsing",
    domain: "news.example.org",
    loading: true,
};

const meta = {
    title: "Composer/ComposerLinkPreviewsView",
    component: Wrapper,
    tags: ["autodocs"],
    args: { items: [page], text: page.url, changed: false, remove: fn() },
} satisfies Meta<Props>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The preview is ready and goes with the message. */
export const Default: Story = {};

/** The site was only just asked. */
export const Loading: Story = { args: { items: [loading] } };

/** One row for each link. */
export const SeveralLinks: Story = { args: { items: [page, loading] } };
