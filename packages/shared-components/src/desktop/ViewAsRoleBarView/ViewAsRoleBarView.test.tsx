import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import { ViewAsRoleBarView, type ViewAsRoleBarViewSnapshot } from "./ViewAsRoleBarView";

function makeVm(snapshot: Partial<ViewAsRoleBarViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<ViewAsRoleBarViewSnapshot>({
            serverName: "Gaming Hub",
            roles: [
                { id: "mods", name: "Moderators", colours: { primary: "#e67e22" }, selected: true },
                { id: "raid", name: "Raid Team", selected: false },
            ],
            ...snapshot,
        }),
        { toggleRole: vi.fn(), backToRoles: vi.fn(), exit: vi.fn() },
    );
}

describe("ViewAsRoleBarView", () => {
    it("says which roles the server is viewed as, and changes them from a menu", async () => {
        const vm = makeVm();
        render(<ViewAsRoleBarView vm={vm} />);
        const bar = screen.getByRole("region", { name: "Viewing the server as a role" });
        expect(bar.textContent).toContain("Viewing Gaming Hub as");
        expect(within(screen.getByRole("list", { name: "Roles" })).getAllByRole("listitem")).toHaveLength(1);
        expect(screen.getByRole("list", { name: "Roles" }).textContent).toBe("Moderators");

        await userEvent.click(screen.getByRole("button", { name: "Change roles" }));
        const raid = await screen.findByRole("menuitemcheckbox", { name: "Raid Team" });
        expect(raid).not.toBeChecked();
        expect(screen.getByRole("menuitemcheckbox", { name: "Moderators" })).toBeChecked();
        await userEvent.click(raid);
        expect(vm.toggleRole).toHaveBeenCalledWith("raid");
    });

    it("shows @everyone when no role is picked", () => {
        render(<ViewAsRoleBarView vm={makeVm({ roles: [{ id: "raid", name: "Raid Team", selected: false }] })} />);
        expect(screen.getByRole("list", { name: "Roles" }).textContent).toBe("@everyone");
    });

    it("goes back to the Roles settings, or out", async () => {
        const vm = makeVm();
        render(<ViewAsRoleBarView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Back to Roles" }));
        expect(vm.backToRoles).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Stop viewing as role" }));
        expect(vm.exit).toHaveBeenCalled();
    });
});
