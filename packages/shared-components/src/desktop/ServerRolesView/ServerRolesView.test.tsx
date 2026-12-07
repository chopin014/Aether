/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import {
    ServerRolesView,
    type RoleEditorSnapshot,
    type ServerRolesViewActions,
    type ServerRolesViewSnapshot,
} from "./ServerRolesView";

function makeActions(): ServerRolesViewActions {
    return {
        setQuery: vi.fn(),
        setUpRoles: vi.fn(),
        createRole: vi.fn(),
        openRole: vi.fn(),
        closeEditor: vi.fn(),
        duplicateRole: vi.fn(),
        deleteRole: vi.fn(),
        reorderRoles: vi.fn(),
        applyNow: vi.fn(),
        viewAsRole: vi.fn(),
        setTab: vi.fn(),
        setName: vi.fn(),
        setStyle: vi.fn(),
        setColour: vi.fn(),
        setGradient: vi.fn(),
        setEmojiIcon: vi.fn(),
        uploadIcon: vi.fn(),
        setHoist: vi.fn(),
        setMentionable: vi.fn(),
        setPermissionQuery: vi.fn(),
        togglePermission: vi.fn(),
        clearPermissions: vi.fn(),
        setMemberQuery: vi.fn(),
        addMember: vi.fn(),
        removeMember: vi.fn(),
        save: vi.fn(),
        reset: vi.fn(),
    };
}

const editor: RoleEditorSnapshot = {
    roleId: "mod",
    isEveryone: false,
    tab: "display",
    name: "Moderator",
    style: "solid",
    colours: { primary: "#3498db" },
    hoist: true,
    mentionable: false,
    canUploadIcon: true,
    permissionQuery: "",
    permissionGroups: [
        {
            id: "general",
            title: "General",
            permissions: [
                {
                    id: "manage_channels",
                    title: "Manage Channels",
                    description: "Create and edit channels.",
                    enabled: true,
                    enforcement: "server",
                    elevated: true,
                },
                {
                    id: "manage_roles",
                    title: "Manage Roles",
                    description: "Edit lower roles.",
                    enabled: false,
                    enforcement: "server",
                    elevated: true,
                    lockedReason: "You need this permission yourself to grant it.",
                },
            ],
        },
        {
            id: "text",
            title: "Text",
            permissions: [
                {
                    id: "attach_files",
                    title: "Attach Files",
                    description: "Upload files.",
                    enabled: false,
                    enforcement: "app",
                    elevated: false,
                    unconfirmed: true,
                },
            ],
        },
    ],
    hasPermissions: true,
    members: [
        { userId: "@alice:example.org", name: "Alice", removable: true },
        { userId: "@bob:example.org", name: "Bob", removable: false },
    ],
    memberQuery: "",
    candidates: [],
    canManageMembers: true,
    viewable: true,
    dirty: false,
    saving: false,
    nag: 0,
};

function makeVm(
    overrides: Partial<ServerRolesViewSnapshot> = {},
): MockViewModel<ServerRolesViewSnapshot> & ServerRolesViewActions {
    return Object.assign(
        new MockViewModel<ServerRolesViewSnapshot>({
            canManage: true,
            canSetUp: false,
            setupSummary: [],
            query: "",
            roles: [
                {
                    id: "admin",
                    name: "Admin",
                    colours: { primary: "#e74c3c" },
                    memberCount: 1,
                    editable: false,
                    viewable: false,
                },
                {
                    id: "mod",
                    name: "Moderator",
                    colours: { primary: "#3498db" },
                    memberCount: 2,
                    editable: true,
                    viewable: true,
                },
                {
                    id: "vip",
                    name: "VIP",
                    colours: { primary: "#9e6bff", secondary: "#9fc1ff" },
                    memberCount: 0,
                    editable: true,
                    viewable: true,
                },
            ],
            memberCount: 10,
            status: { outOfDate: 0, notes: [] },
            busy: false,
            ...overrides,
        }),
        makeActions(),
    );
}

describe("ServerRolesView", () => {
    describe("role list", () => {
        it("lists roles highest first and opens one", async () => {
            const vm = makeVm();
            render(<ServerRolesView vm={vm} />);
            const rows = screen.getAllByRole("row").slice(1);
            ["Admin", "Moderator", "VIP"].forEach((name, index) =>
                expect(within(rows[index]).getByRole("button", { name })).toBeInTheDocument(),
            );
            // A gradient role's dot is painted with its colours, not the grey of a role without one.
            const dot = rows[2].querySelector("[style*='--role-colour-1']")!;
            expect(getComputedStyle(dot).backgroundImage).toMatch(/linear-gradient/);
            await userEvent.click(screen.getByRole("button", { name: "Moderator" }));
            expect(vm.openRole).toHaveBeenCalledWith("mod");
            await userEvent.click(screen.getByRole("button", { name: /Default permissions/ }));
            expect(vm.openRole).toHaveBeenCalledWith("everyone");
        });

        it("filters by name and reports when nothing matches", () => {
            render(<ServerRolesView vm={makeVm({ query: "zzz" })} />);
            expect(screen.getByText("No results")).toBeInTheDocument();
        });

        it("creates roles and offers setup from power levels", async () => {
            const vm = makeVm({ canSetUp: true, setupSummary: ["Moderator — 2 people"] });
            render(<ServerRolesView vm={vm} />);
            expect(screen.getByText("Moderator — 2 people")).toBeInTheDocument();
            await userEvent.click(screen.getAllByRole("button", { name: "Set up roles" })[0]);
            expect(vm.setUpRoles).toHaveBeenCalled();
            await userEvent.click(screen.getByRole("button", { name: "Create role" }));
            expect(vm.createRole).toHaveBeenCalled();
        });

        it("hides management for people who can't manage roles", () => {
            const vm = makeVm({ canManage: false });
            const roles = vm.getSnapshot().roles.map((role) => ({ ...role, editable: false, viewable: false }));
            render(<ServerRolesView vm={makeVm({ canManage: false, roles })} />);
            expect(screen.queryByRole("button", { name: "Create role" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: /More options/ })).not.toBeInTheDocument();
        });

        it("reorders by dragging a role above another", () => {
            const vm = makeVm();
            render(<ServerRolesView vm={vm} />);
            const rows = screen.getAllByRole("row").slice(1);
            const dataTransfer = new DataTransfer();
            fireEvent.dragStart(rows[2], { dataTransfer });
            // Drop on the top half of the Moderator row, so VIP lands above it.
            vi.spyOn(rows[1], "getBoundingClientRect").mockReturnValue({ top: 0, height: 40 } as DOMRect);
            fireEvent.dragOver(rows[1], { clientY: 5, dataTransfer });
            fireEvent.drop(rows[1], { dataTransfer });
            expect(vm.reorderRoles).toHaveBeenCalledWith(["admin", "vip", "mod"]);
        });

        it("asks before deleting a role", async () => {
            const vm = makeVm();
            render(<ServerRolesView vm={vm} />);
            await userEvent.click(screen.getByRole("button", { name: "More options for VIP" }));
            await userEvent.click(screen.getByRole("menuitem", { name: "Delete role" }));
            expect(screen.getByRole("alert").textContent).toMatch(/Delete \W*VIP\W*\?/);
            expect(vm.deleteRole).not.toHaveBeenCalled();
            await userEvent.click(screen.getByRole("button", { name: "Delete" }));
            expect(vm.deleteRole).toHaveBeenCalledWith("vip");
        });

        it("views the server as a role from its menu, between Duplicate and Delete as on Discord", async () => {
            const vm = makeVm();
            render(<ServerRolesView vm={vm} />);
            await userEvent.click(screen.getByRole("button", { name: "More options for VIP" }));
            expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
                "Duplicate",
                "View Server As Role",
                "Delete role",
            ]);
            await userEvent.click(screen.getByRole("menuitem", { name: "View Server As Role" }));
            expect(vm.viewAsRole).toHaveBeenCalledWith("vip");
        });

        it("offers viewing as a role only for the roles the user may view the server as", async () => {
            render(<ServerRolesView vm={makeVm()} />);
            await userEvent.click(screen.getByRole("button", { name: "More options for Admin" }));
            expect(screen.queryByRole("menuitem", { name: "View Server As Role" })).not.toBeInTheDocument();
        });

        it("shows progress, channels left behind and notes", async () => {
            const { rerender } = render(
                <ServerRolesView
                    vm={makeVm({ status: { outOfDate: 0, notes: [], progress: { done: 2, total: 5 } } })}
                />,
            );
            expect(screen.getByRole("status").textContent).toMatch(/2\W* of \W*5/);
            expect(screen.getByRole("status").textContent).not.toMatch(/slow down/);
            rerender(
                <ServerRolesView
                    vm={makeVm({ status: { outOfDate: 0, notes: [], progress: { done: 2, total: 5, waiting: true } } })}
                />,
            );
            expect(screen.getByRole("status").textContent).toMatch(/asked to slow down/);
            const vm = makeVm({ status: { outOfDate: 3, notes: ["A note"] } });
            rerender(<ServerRolesView vm={vm} />);
            expect(screen.getByText("3 channels don't match the roles yet.")).toBeInTheDocument();
            expect(screen.getByText("1 note on how Matrix applies these roles")).toBeInTheDocument();
            await userEvent.click(screen.getByRole("button", { name: "Update now" }));
            expect(vm.applyNow).toHaveBeenCalled();
        });
    });

    describe("role editor", () => {
        it("edits the name, style, colour and switches", async () => {
            const vm = makeVm({ editor });
            render(<ServerRolesView vm={vm} />);
            expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Edit role — Moderator");
            fireEvent.change(screen.getByRole("textbox", { name: /Role name/ }), { target: { value: "Mods" } });
            expect(vm.setName).toHaveBeenCalledWith("Mods");
            await userEvent.click(screen.getByRole("button", { name: /Gradient/ }));
            expect(vm.setStyle).toHaveBeenCalledWith("gradient");
            expect(screen.getByRole("button", { name: "#3498db" })).toHaveAttribute("aria-pressed", "true");
            await userEvent.click(screen.getByRole("button", { name: "#e91e63" }));
            expect(vm.setColour).toHaveBeenCalledWith(0, "#e91e63");
            await userEvent.click(screen.getByRole("button", { name: "Default" }));
            expect(vm.setColour).toHaveBeenCalledWith(0, undefined);
            await userEvent.click(screen.getByRole("switch", { name: /Display role members separately/ }));
            expect(vm.setHoist).toHaveBeenCalledWith(false);
            await userEvent.click(screen.getByRole("switch", { name: /Allow anyone to @mention/ }));
            expect(vm.setMentionable).toHaveBeenCalledWith(true);
        });

        it("views the server as the role from the foot of the Display tab", async () => {
            const vm = makeVm({ editor });
            const { rerender } = render(<ServerRolesView vm={vm} />);
            const section = screen.getByRole("region", { name: "View Server As Role" });
            expect(section.textContent).toContain(
                "This will let you test what actions this role can take and what channels it can see.",
            );
            await userEvent.click(within(section).getByRole("button", { name: "View Server As Role" }));
            expect(vm.viewAsRole).toHaveBeenCalledWith("mod");

            rerender(<ServerRolesView vm={makeVm({ editor: { ...editor, viewable: false } })} />);
            expect(screen.queryByRole("region", { name: "View Server As Role" })).not.toBeInTheDocument();
        });

        it("offers gradient presets for gradient roles", async () => {
            const vm = makeVm({
                editor: { ...editor, style: "gradient", colours: { primary: "#9e6bff", secondary: "#9fc1ff" } },
            });
            render(<ServerRolesView vm={vm} />);
            const presets = screen.getByRole("group", { name: "Gradient presets" });
            expect(within(presets).getByRole("button", { name: "#9e6bff → #9fc1ff" })).toHaveAttribute(
                "aria-pressed",
                "true",
            );
            await userEvent.click(within(presets).getByRole("button", { name: "#aa3b3b → #ff4848" }));
            expect(vm.setGradient).toHaveBeenCalledWith({ primary: "#aa3b3b", secondary: "#ff4848" });
        });

        it("switches tabs and toggles permissions, explaining locks and enforcement", async () => {
            const vm = makeVm({ editor: { ...editor, tab: "permissions" } });
            render(<ServerRolesView vm={vm} />);
            await userEvent.click(screen.getByRole("tab", { name: "Display" }));
            expect(vm.setTab).toHaveBeenCalledWith("display");
            await userEvent.click(screen.getByRole("switch", { name: "Manage Channels" }));
            expect(vm.togglePermission).toHaveBeenCalledWith("manage_channels", false);
            expect(screen.getByRole("switch", { name: "Manage Roles" })).toBeDisabled();
            expect(screen.getByText("You need this permission yourself to grant it.")).toBeInTheDocument();
            expect(screen.getByText(/not active yet/)).toBeInTheDocument();
            expect(screen.getByText("Aether only")).toBeInTheDocument();
            await userEvent.click(screen.getByRole("button", { name: "Clear permissions" }));
            expect(vm.clearPermissions).toHaveBeenCalled();
        });

        it("filters permissions by the search", () => {
            render(
                <ServerRolesView
                    vm={makeVm({ editor: { ...editor, tab: "permissions", permissionQuery: "files" } })}
                />,
            );
            expect(screen.getByRole("status")).toHaveTextContent("1 permission found");
            expect(screen.queryByRole("switch", { name: "Manage Channels" })).not.toBeInTheDocument();
            expect(screen.getByRole("switch", { name: "Attach Files" })).toBeInTheDocument();
        });

        it("adds and removes members", async () => {
            const vm = makeVm({
                editor: {
                    ...editor,
                    tab: "members",
                    memberQuery: "car",
                    candidates: [{ userId: "@carol:example.org", name: "Carol", removable: false }],
                },
            });
            render(<ServerRolesView vm={vm} />);
            await userEvent.click(screen.getByRole("button", { name: "Add" }));
            expect(vm.addMember).toHaveBeenCalledWith("@carol:example.org");
            // Nobody holding the role matches "car", but the match to add is enough of an answer.
            expect(screen.queryByText("No results")).not.toBeInTheDocument();
        });

        it("lists holders with remove buttons only where allowed", async () => {
            const vm = makeVm({ editor: { ...editor, tab: "members" } });
            render(<ServerRolesView vm={vm} />);
            await userEvent.click(screen.getByRole("button", { name: "Remove Alice from this role" }));
            expect(vm.removeMember).toHaveBeenCalledWith("@alice:example.org");
            expect(screen.queryByRole("button", { name: "Remove Bob from this role" })).not.toBeInTheDocument();
        });

        it("shows the unsaved bar, saves, resets and shakes when nagged", async () => {
            const vm = makeVm({ editor: { ...editor, dirty: true } });
            const { rerender } = render(<ServerRolesView vm={vm} />);
            const bar = screen.getByRole("region", { name: "Careful — you have unsaved changes!" });
            await userEvent.click(within(bar).getByRole("button", { name: "Save changes" }));
            expect(vm.save).toHaveBeenCalled();
            await userEvent.click(within(bar).getByRole("button", { name: "Reset" }));
            expect(vm.reset).toHaveBeenCalled();
            rerender(<ServerRolesView vm={makeVm({ editor: { ...editor, dirty: true, nag: 1 } })} />);
            expect(screen.getByRole("region", { name: /unsaved changes/ }).className).toMatch(/Shake/);
        });

        it("locks the editor for roles above the user's own", () => {
            render(
                <ServerRolesView
                    vm={makeVm({ editor: { ...editor, lockedReason: "You can only edit roles below your own." } })}
                />,
            );
            expect(screen.getByRole("note")).toHaveTextContent("You can only edit roles below your own.");
            expect(screen.getByRole("textbox", { name: /Role name/ })).toBeDisabled();
            expect(screen.getByRole("button", { name: "Choose emoji" })).toHaveAttribute("aria-disabled", "true");
        });

        it("only shows permissions for the everyone role and goes back to the list", async () => {
            const vm = makeVm({ editor: { ...editor, roleId: "everyone", isEveryone: true, tab: "permissions" } });
            render(<ServerRolesView vm={vm} />);
            expect(screen.getAllByRole("tab")).toHaveLength(1);
            await userEvent.click(screen.getByRole("button", { name: "Back" }));
            expect(vm.closeEditor).toHaveBeenCalled();
            await userEvent.click(screen.getByRole("button", { name: "VIP" }));
            expect(vm.openRole).toHaveBeenCalledWith("vip");
        });
    });
});
