/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { fn } from "storybook/test";

import type { Meta, StoryObj } from "@storybook/react-vite";
import {
    StickerPickerView,
    type StickerPickerCategory,
    type StickerPickerViewActions,
    type StickerPickerViewSnapshot,
} from "./StickerPickerView";
import { useMockedViewModel } from "../../../core/viewmodel";
import { withViewDocs } from "../../../../.storybook/withViewDocs";

/** A plain coloured shape standing in for a sticker image. */
function shape(colour: string, label: string): string {
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="${colour}"/>` +
        `<text x="32" y="40" font-size="20" text-anchor="middle" fill="white" font-family="sans-serif">${label}</text></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const sticker = (shortcode: string, colour: string): StickerPickerCategory["stickers"][number] => ({
    key: shortcode,
    shortcode,
    imageUrl: shape(colour, shortcode.slice(0, 2)),
});

const CATEGORIES: StickerPickerCategory[] = [
    {
        id: "server",
        name: "Gaming Club",
        stickers: ["gg", "wp", "lol", "hype", "rip", "pog"].map((code, i) =>
            sticker(code, ["#5865f2", "#3ba55c", "#faa61a", "#ed4245", "#747f8d", "#eb459e"][i]),
        ),
    },
    {
        id: "mine",
        name: "Your stickers",
        iconUrl: shape("#00a8fc", "me"),
        stickers: [sticker("wave", "#00a8fc"), sticker("thanks", "#57f287")],
    },
];

type StickerPickerProps = StickerPickerViewSnapshot & StickerPickerViewActions;

const StickerPickerViewWrapperImpl = ({ setQuery, sendSticker, ...rest }: StickerPickerProps): JSX.Element => {
    const vm = useMockedViewModel(rest, { setQuery, sendSticker });
    return (
        <div style={{ width: 360, height: 420 }}>
            <StickerPickerView vm={vm} />
        </div>
    );
};
const StickerPickerViewWrapper = withViewDocs(StickerPickerViewWrapperImpl, StickerPickerView);

const meta = {
    title: "Room/Composer/StickerPickerView",
    component: StickerPickerViewWrapper,
    tags: ["autodocs"],
    args: {
        query: "",
        categories: CATEGORIES,
        setQuery: fn(),
        sendSticker: fn(),
    },
} satisfies Meta<typeof StickerPickerViewWrapper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const OnePack: Story = {
    args: { categories: CATEGORIES.slice(0, 1) },
};

export const NoResults: Story = {
    args: { query: "zzz", categories: [] },
};
