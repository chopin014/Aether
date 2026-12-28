import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../../../../core/viewmodel";
import { FileTileView, type FileTileViewActions, type FileTileViewSnapshot } from "./FileTileView";

class TestViewModel extends MockViewModel<FileTileViewSnapshot> implements FileTileViewActions {
    public download = vi.fn();
    public open = vi.fn();
}

function renderTile(overrides: Partial<FileTileViewSnapshot> = {}): TestViewModel {
    const vm = new TestViewModel({ name: "report.pdf", size: 312_000, downloadState: "idle", ...overrides });
    render(<FileTileView vm={vm} />);
    return vm;
}

describe("FileTileView", () => {
    it("shows the file and downloads it", () => {
        const vm = renderTile();
        expect(screen.getByTitle("report.pdf")).toBeInTheDocument();
        expect(screen.getByText("305 KB")).toBeInTheDocument();
        expect(screen.getAllByRole("button")).toHaveLength(1);
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        expect(vm.download).toHaveBeenCalled();
    });

    it("opens a file the app can show", () => {
        const vm = renderTile({ openLabel: "Open PDF", size: undefined });
        expect(screen.getByText("Size unknown")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Open PDF" }));
        expect(vm.open).toHaveBeenCalled();
    });

    it("shows a download going on, without a second one on offer", () => {
        renderTile({ downloadState: "busy" });
        expect(screen.getByRole("progressbar", { name: "Downloading" })).toBeInTheDocument();
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("says when a download did not work, and tries again", () => {
        const vm = renderTile({ downloadState: "failed" });
        expect(screen.getByText("Couldn't download it")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(vm.download).toHaveBeenCalled();
    });
});
