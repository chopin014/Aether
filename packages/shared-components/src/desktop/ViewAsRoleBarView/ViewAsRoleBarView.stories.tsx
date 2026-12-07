import React, { type JSX } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { ViewAsRoleBarView, type ViewAsRoleBarViewActions, type ViewAsRoleBarViewSnapshot } from "./ViewAsRoleBarView";
import { useMockedViewModel } from "../../core/viewmodel";

const actions: ViewAsRoleBarViewActions = {
    toggleRole: fn(),
    backToRoles: fn(),
    disable: fn(),
};

function BarStory(snapshot: ViewAsRoleBarViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<ViewAsRoleBarViewSnapshot, ViewAsRoleBarViewActions>(snapshot, actions);
    return <ViewAsRoleBarView vm={vm} />;
}

const roles: ViewAsRoleBarViewSnapshot["roles"] = [
    { id: "mods", name: "Moderators", colours: { primary: "#e67e22" }, selected: true },
    { id: "raid", name: "Raid Team", colours: { primary: "#9e6bff", secondary: "#9fc1ff" }, selected: false },
    { id: "members", name: "Members", selected: false },
];

const meta = {
    title: "Desktop/ViewAsRoleBar",
    component: BarStory,
    args: { viewingCount: 1, roles, canChangeRoles: true },
    parameters: { layout: "fullscreen" },
} satisfies Meta<typeof BarStory>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

export const OneRole: Story = {};
/** Several roles at once, as their permissions add up. */
export const SeveralRoles: Story = {
    args: { viewingCount: 2, roles: roles.map((role) => ({ ...role, selected: role.id !== "members" })) },
};
/** No roles picked: the server as someone with just @everyone sees it. */
export const EveryoneOnly: Story = {
    args: { viewingCount: 0, roles: roles.map((role) => ({ ...role, selected: false })) },
};
/** The "Select Roles" popout, open. */
export const SelectRoles: Story = {
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Select Roles" }));
        await expect(within(document.body).getByRole("dialog", { name: "Select Roles" })).toBeVisible();
    },
};
