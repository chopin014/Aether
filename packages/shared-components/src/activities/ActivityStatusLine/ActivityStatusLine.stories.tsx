import { type Meta, type StoryObj } from "@storybook/react-vite";

import { ActivityStatusLine } from "./ActivityStatusLine";

const meta = {
    title: "Activities/ActivityStatusLine",
    component: ActivityStatusLine,
    tags: ["autodocs"],
    args: { items: [{ kind: "playing", name: "inZOI" }] },
} satisfies Meta<typeof ActivityStatusLine>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** One game. */
export const Playing: Story = {};

/** More than one thing at once: the first is written out and the rest are counted. */
export const SeveralThings: Story = {
    args: {
        items: [
            { kind: "playing", name: "Subnautica 2 with Medal" },
            { kind: "listening", name: "Spotify" },
            { kind: "voice", name: "General" },
        ],
    },
};

/** A stream wins over everything else. */
export const Streaming: Story = { args: { items: [{ kind: "streaming", name: "Hollow Knight" }] } };
