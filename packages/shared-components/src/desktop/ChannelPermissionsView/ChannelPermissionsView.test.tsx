/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import { ChannelPermissionsView, type ChannelPermissionsViewSnapshot } from "./ChannelPermissionsView";

const everyone = { key: "role:everyone", kind: "role" as const, name: "@everyone", removable: false };
const staff = { key: "role:staff", kind: "role" as const, name: "Staff", removable: true };

function makeVm(snapshot: Partial<ChannelPermissionsViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<ChannelPermissionsViewSnapshot>({
            isPrivate: false,
            access: [],
            overrides: [everyone, staff],
            selectedKey: everyone.key,
            groups: [
                {
                    id: "text",
                    title: "Text",
                    permissions: [
                        {
                            id: "send_messages",
                            title: "Send Messages",
                            description: "Lets members talk.",
                            enforcement: "server",
                            value: "inherit",
                        },
                    ],
                },
            ],
            dirty: false,
            saving: false,
            nag: 0,
            status: { outOfDate: 0, notes: [] },
            ...snapshot,
        }),
        {
            setPrivate: vi.fn(),
            openPicker: vi.fn(),
            closePicker: vi.fn(),
            setPickerQuery: vi.fn(),
            pick: vi.fn(),
            removeAccess: vi.fn(),
            selectOverride: vi.fn(),
            removeOverride: vi.fn(),
            setOverride: vi.fn(),
            save: vi.fn(),
            reset: vi.fn(),
            applyNow: vi.fn(),
        },
    );
}

describe("ChannelPermissionsView", () => {
    it("makes the channel private and lets chosen roles in", async () => {
        const vm = makeVm();
        const { rerender } = render(<ChannelPermissionsView vm={vm} />);
        await userEvent.click(screen.getByRole("switch", { name: "Private Channel" }));
        expect(vm.setPrivate).toHaveBeenCalledWith(true);

        const picking = makeVm({
            isPrivate: true,
            picker: { purpose: "access", query: "", results: [staff] },
        });
        rerender(<ChannelPermissionsView vm={picking} />);
        expect(screen.getByText("No roles or members added yet.")).toBeVisible();
        const results = screen.getByRole("list", { name: "Search for roles or members" });
        await userEvent.click(within(results).getByRole("button", { name: "Staff" }));
        expect(picking.pick).toHaveBeenCalledWith("role:staff");

        const open = makeVm({ isPrivate: true, access: [staff] });
        rerender(<ChannelPermissionsView vm={open} />);
        await userEvent.click(screen.getByRole("button", { name: "Remove Staff" }));
        expect(open.removeAccess).toHaveBeenCalledWith("role:staff");
    });

    it("switches an override three ways and saves", async () => {
        const vm = makeVm({ dirty: true });
        render(<ChannelPermissionsView vm={vm} />);
        const group = screen.getByRole("radiogroup", { name: "Send Messages" });
        expect(screen.getByRole("radio", { name: "Use the server's roles" })).toBeChecked();
        expect(group).toBeVisible();
        await userEvent.click(screen.getByRole("radio", { name: "Deny" }));
        expect(vm.setOverride).toHaveBeenCalledWith("send_messages", "deny");
        await userEvent.click(screen.getByRole("button", { name: "Staff" }));
        expect(vm.selectOverride).toHaveBeenCalledWith("role:staff");
        await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
        expect(vm.save).toHaveBeenCalled();
    });

    it("shows why nothing can be changed, with every control off", () => {
        render(<ChannelPermissionsView vm={makeVm({ lockedReason: "You need Manage Roles here." })} />);
        expect(screen.getByText("You need Manage Roles here.")).toBeVisible();
        expect(screen.getByRole("switch", { name: "Private Channel" })).toBeDisabled();
        expect(screen.getByRole("radio", { name: "Allow" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Add a role or member" })).toBeNull();
    });
});
