import { type Meta, type StoryObj } from "@storybook/react-vite";

import { LiveBadge } from "./LiveBadge";

const meta = {
    title: "Desktop/Live badge",
    component: LiveBadge,
    args: { size: "small" },
} satisfies Meta<typeof LiveBadge>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

/** Beside a name in the voice channel list. */
export const Small: Story = {};

/** On a call tile. */
export const Medium: Story = { args: { size: "medium" } };
