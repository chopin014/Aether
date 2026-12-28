import React, { type ReactNode } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import {
    LinkPreviewsView,
    type LinkPreviewItem,
    type LinkPreviewsViewActions,
    type LinkPreviewsViewSnapshot,
} from "./LinkPreviewsView";
import { useMockedViewModel } from "../../../../../core/viewmodel/useMockedViewModel";
import { withViewDocs } from "../../../../../../.storybook/withViewDocs";
import imageFile from "../../../../../../static/element.png";

type Props = LinkPreviewsViewSnapshot & LinkPreviewsViewActions;

const WrapperImpl = ({ show, cancel, toggleAll, play, watchTogether, answerAlways, ...snapshot }: Props): ReactNode => {
    const vm = useMockedViewModel(snapshot, { show, cancel, toggleAll, play, watchTogether, answerAlways });
    return <LinkPreviewsView vm={vm} />;
};

const Wrapper = withViewDocs(WrapperImpl, LinkPreviewsView);

const BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj";
const picture = { src: imageFile, width: 1200, height: 630, blurhash: BLURHASH };
const page: LinkPreviewItem = {
    url: "https://example.org/design",
    domain: "example.org",
    state: "ready",
    title: "Design Builder: everything your team needs to ship a brand in one afternoon",
    description: "Templates, colours and type in one place. Build a page, share it with your team and publish it.",
    icon: imageFile,
    picture,
};
const article: LinkPreviewItem = {
    url: "https://news.example.org/in-kernel-parsing",
    domain: "news.example.org",
    state: "ready",
    title: "Accelerating web servers with in-kernel parsing",
};
const video: LinkPreviewItem = {
    ...page,
    url: "https://youtu.be/dQw4w9WgXcQ",
    domain: "youtu.be",
    title: "Never gonna give you up",
    author: "Rick Astley",
    description: undefined,
    video: true,
    playable: true,
    picture: { ...picture, height: 675 },
};
const bare: LinkPreviewItem = { url: "https://example.org/brand-kit", domain: "example.org", state: "ask" };

const meta = {
    title: "Timeline/Timeline Body/LinkPreviewsView",
    component: Wrapper,
    tags: ["autodocs"],
    args: {
        items: [page],
        hiddenCount: 0,
        expanded: false,
        show: fn(),
        cancel: fn(),
        toggleAll: fn(),
        play: fn(),
        watchTogether: fn(),
        answerAlways: fn(),
    },
} satisfies Meta<Props>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The picture is still on its way: the blurred one is in its place. */
export const PictureComing: Story = { args: { items: [{ ...page, picture: { ...picture, src: undefined } }] } };

export const Video: Story = { args: { items: [video] } };

/** In a call, a video can be shown to everyone in it. */
export const VideoInCall: Story = { args: { items: [{ ...video, watchTogether: "offer" }] } };

export const VideoShownInCall: Story = { args: { items: [{ ...video, watchTogether: "added" }] } };

/** Of a person's post, whose words stay below the video. */
export const VideoPost: Story = {
    args: { items: [{ ...video, post: true, drawnPlay: true, description: page.description }] },
};

export const RowInCall: Story = { args: { items: [{ ...video, compact: true, watchTogether: "offer" }] } };

export const WithoutPicture: Story = { args: { items: [article] } };

/** The preview came in with the message already on screen. */
export const Compact: Story = { args: { items: [{ ...page, compact: true }] } };

export const SquarePicture: Story = {
    args: { items: [{ ...article, picture: { ...picture, width: 640, height: 640 } }] },
};

export const Ask: Story = { args: { items: [bare] } };

export const Loading: Story = { args: { items: [{ ...bare, state: "loading" }] } };

export const Unavailable: Story = { args: { items: [{ ...bare, state: "unavailable" }] } };

export const OfferAlways: Story = { args: { items: [{ ...page, compact: true }], offerAlways: true } };

export const SeveralLinks: Story = { args: { items: [page, article], hiddenCount: 3 } };
