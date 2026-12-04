/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import { MemberTimeoutDialogView, type MemberTimeoutDialogViewSnapshot } from "./MemberTimeoutDialogView";

function makeVm(snapshot: Partial<MemberTimeoutDialogViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<MemberTimeoutDialogViewSnapshot>({
            personName: "hLiTz",
            duration: "60s",
            reason: "",
            busy: false,
            ...snapshot,
        }),
        { setDuration: vi.fn(), setReason: vi.fn(), submit: vi.fn(), cancel: vi.fn() },
    );
}

describe("MemberTimeoutDialogView", () => {
    it("picks a duration and a reason, then times the person out or cancels", async () => {
        const vm = makeVm();
        render(<MemberTimeoutDialogView vm={vm} />);
        expect(screen.getByRole("heading", { name: "Timeout hLiTz" })).toBeVisible();
        expect(screen.getByRole("radio", { name: "60 seconds" })).toBeChecked();

        await userEvent.click(screen.getByText("1 week"));
        expect(vm.setDuration).toHaveBeenCalledWith("1w");
        fireEvent.change(screen.getByRole("textbox", { name: /Reason/ }), { target: { value: "Spam" } });
        expect(vm.setReason).toHaveBeenCalledWith("Spam");

        await userEvent.click(screen.getByRole("button", { name: "Timeout" }));
        expect(vm.submit).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(vm.cancel).toHaveBeenCalled();
    });

    it("holds the controls while sending and shows why it failed", () => {
        render(<MemberTimeoutDialogView vm={makeVm({ busy: true, error: "No permission" })} />);
        expect(screen.getByRole("radio", { name: "60 seconds" })).toBeDisabled();
        expect(screen.getByRole("textbox", { name: /Reason/ })).toBeDisabled();
        expect(screen.getByRole("alert")).toHaveTextContent("No permission");
    });
});
