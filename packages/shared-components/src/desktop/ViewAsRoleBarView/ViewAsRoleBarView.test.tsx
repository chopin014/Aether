import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import { ViewAsRoleBarView, type ViewAsRoleBarViewSnapshot } from "./ViewAsRoleBarView";

function makeVm(snapshot: Partial<ViewAsRoleBarViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<ViewAsRoleBarViewSnapshot>({
            viewingCount: 1,
            roles: [
                { id: "mods", name: "Moderators", colours: { primary: "#e67e22" }, selected: true },
                { id: "raid", name: "Raid Team", selected: false },
            ],
            canChangeRoles: true,
            ...snapshot,
        }),
        { toggleRole: vi.fn(), backToRoles: vi.fn(), disable: vi.fn() },
    );
}

describe("ViewAsRoleBarView", () => {
    it("says how many roles the server is viewed as, in Discord's words", () => {
        const { rerender } = render(<ViewAsRoleBarView vm={makeVm()} />);
        const notice = screen.getByRole("region", { name: "Viewing the server as a role" });
        expect(notice.textContent).toContain("You are viewing this server as 1 role.");
        rerender(<ViewAsRoleBarView vm={makeVm({ viewingCount: 2 })} />);
        expect(notice.textContent).toContain("You are viewing this server as 2 roles.");
        rerender(<ViewAsRoleBarView vm={makeVm({ viewingCount: 0 })} />);
        expect(notice.textContent).toContain("You are viewing this server as @everyone.");
    });

    it("picks roles from a searchable popout, with @everyone always ticked", async () => {
        const vm = makeVm();
        render(<ViewAsRoleBarView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Select Roles" }));
        const picker = screen.getByRole("dialog", { name: "Select Roles" });
        expect(within(picker).getByRole("searchbox", { name: "Search Roles" })).toHaveFocus();
        const options = within(picker).getAllByRole("option");
        expect(options.map((option) => option.textContent)).toEqual(["Moderators", "Raid Team", "@everyone"]);
        expect(options.map((option) => option.getAttribute("aria-selected"))).toEqual(["true", "false", "true"]);
        expect(options[2].getAttribute("aria-disabled")).toBe("true");

        await userEvent.click(options[1]);
        expect(vm.toggleRole).toHaveBeenCalledWith("raid");
        await userEvent.click(options[2]);
        expect(vm.toggleRole).toHaveBeenCalledTimes(1);

        await userEvent.type(within(picker).getByRole("searchbox", { name: "Search Roles" }), "raid");
        expect(
            within(picker)
                .getAllByRole("option")
                .map((option) => option.textContent),
        ).toEqual(["Raid Team"]);

        await userEvent.keyboard("{Escape}");
        expect(screen.queryByRole("dialog", { name: "Select Roles" })).toBeNull();
    });

    it("tells people who may no longer change the roles", async () => {
        render(<ViewAsRoleBarView vm={makeVm({ canChangeRoles: false })} />);
        await userEvent.click(screen.getByRole("button", { name: "Select Roles" }));
        expect(screen.getByRole("dialog", { name: "Select Roles" }).textContent).toBe(
            "You do not have permissions to use this feature",
        );
    });

    it("goes back to the Roles settings, or turns the view off", async () => {
        const vm = makeVm();
        render(<ViewAsRoleBarView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Back to Roles Settings" }));
        expect(vm.backToRoles).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Disable" }));
        expect(vm.disable).toHaveBeenCalled();
    });
});
