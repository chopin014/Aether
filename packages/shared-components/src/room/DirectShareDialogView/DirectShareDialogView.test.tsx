/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../core/viewmodel";
import {
    DirectShareDialogView,
    type DirectShareDialogViewActions,
    type DirectShareDialogViewSnapshot,
} from "./DirectShareDialogView";

class TestViewModel extends MockViewModel<DirectShareDialogViewSnapshot> implements DirectShareDialogViewActions {
    public confirm = vi.fn();
    public cancel = vi.fn();
}

const modpack = { name: "Create: Above and Beyond", kind: "folder" as const, size: 1.2 * 1024 * 1024 * 1024 };

describe("DirectShareDialogView", () => {
    it("explains sending, including that the other computer sees your IP address", () => {
        const vm = new TestViewModel({ mode: "send", items: [modpack], serverLimit: null });
        render(<DirectShareDialogView vm={vm} />);

        expect(screen.getByRole("heading", { name: "Send it straight to them" })).toBeInTheDocument();
        expect(screen.getByText("Create: Above and Beyond")).toBeInTheDocument();
        expect(screen.getByText("They can see your IP address")).toBeInTheDocument();
        expect(screen.getByText("Available while you're online")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Send directly" }));
        expect(vm.confirm).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(vm.cancel).toHaveBeenCalled();
    });

    it("says why a file goes directly when it is over the server's limit", () => {
        const vm = new TestViewModel({
            mode: "send",
            items: [{ name: "world.zip", kind: "file", size: 64e6 }],
            serverLimit: 10 * 1024 * 1024,
        });
        render(<DirectShareDialogView vm={vm} />);

        expect(screen.getByText(/Your server only accepts files up to 10 MB/)).toBeInTheDocument();
    });

    it("names who the download comes from", () => {
        const vm = new TestViewModel({ mode: "download", items: [], serverLimit: null, sharerName: "Alice" });
        render(<DirectShareDialogView vm={vm} />);

        expect(screen.getByRole("heading", { name: "Download straight from Alice" })).toBeInTheDocument();
        expect(screen.getByText("Works while they're online")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        expect(vm.confirm).toHaveBeenCalled();
    });

    it("only has a button to close when explaining", () => {
        const vm = new TestViewModel({ mode: "explain", items: [], serverLimit: null });
        render(<DirectShareDialogView vm={vm} />);

        expect(screen.getByRole("heading", { name: "How direct sharing works" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Got it" }));
        expect(vm.confirm).toHaveBeenCalled();
    });
});
