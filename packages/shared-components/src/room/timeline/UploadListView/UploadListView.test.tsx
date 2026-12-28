import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../../core/viewmodel";
import {
    type UploadListItem,
    UploadListView,
    type UploadListViewActions,
    type UploadListViewSnapshot,
} from "./UploadListView";

class TestViewModel extends MockViewModel<UploadListViewSnapshot> implements UploadListViewActions {
    public cancel = vi.fn();
    public retry = vi.fn();
    public dismiss = vi.fn();
}

const MB = 1024 * 1024;

function renderList(...states: UploadListItem["state"][]): TestViewModel {
    const vm = new TestViewModel({ uploads: states.map((state, id) => ({ id, name: `file${id}.pdf`, state })) });
    render(<UploadListView vm={vm} />);
    return vm;
}

describe("UploadListView", () => {
    it("is not there without files", () => {
        renderList();
        expect(screen.queryByRole("list")).toBeNull();
    });

    it("shows how much of a file is sent, and stops it", () => {
        const vm = renderList({ kind: "uploading", size: 2 * MB, done: MB });
        expect(screen.getByText("Sending · 1 MB of 2 MB")).toBeInTheDocument();
        expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(vm.cancel).toHaveBeenCalledWith(0);
    });

    it.each([
        ["before the first bytes", 0],
        ["after the last ones", MB],
    ])("counts nothing %s", (_, done) => {
        renderList({ kind: "uploading", size: MB, done });
        expect(screen.getByText("Sending…")).toBeInTheDocument();
        expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    });

    it("says that files shared directly are being made ready", () => {
        renderList({ kind: "preparing", size: 4 * MB, done: MB });
        expect(screen.getByText("Getting it ready to share · 25%")).toBeInTheDocument();
    });

    it("says why a file was not sent, with a way to send it again or give up", () => {
        const vm = renderList(
            { kind: "failed", reason: "offline", canRetry: true },
            { kind: "failed", reason: "too-big", canRetry: false },
        );
        expect(screen.getByText("Not sent · no internet")).toBeInTheDocument();
        expect(screen.getByText("Not sent · too big")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Send again" }));
        expect(vm.retry).toHaveBeenCalledExactlyOnceWith(0);
        fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[1]);
        expect(vm.dismiss).toHaveBeenCalledWith(1);
    });
});
