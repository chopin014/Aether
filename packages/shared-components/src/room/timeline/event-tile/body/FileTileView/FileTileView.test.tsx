import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../../../../core/viewmodel";
import { FileTileView, type FileTileViewActions, type FileTileViewSnapshot } from "./FileTileView";

class TestViewModel extends MockViewModel<FileTileViewSnapshot> implements FileTileViewActions {
    public download = vi.fn();
    public open = vi.fn();
    public togglePreview = vi.fn();
    public askForPreview = vi.fn();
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

    it("shows and hides a preview that is there on demand", () => {
        const vm = renderTile({ previewOnDemand: true });
        fireEvent.click(screen.getByRole("button", { name: "Show preview", expanded: false }));
        expect(vm.askForPreview).toHaveBeenCalled();
        renderTile({ previewOnDemand: true, preview: { hasMore: false, expanded: false } });
        expect(screen.getByRole("button", { name: "Hide preview", expanded: true })).toBeInTheDocument();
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

    it("shows a table's columns and rows, and more of them when asked", () => {
        const vm = renderTile({
            name: "lojas.csv",
            lineCount: 48,
            preview: {
                contents: {
                    kind: "table",
                    rows: [
                        ["Loja", "Perfil"],
                        ["Aurora", "@aurora"],
                    ],
                },
                hasMore: true,
                expanded: false,
            },
        });
        expect(screen.getByText("305 KB · 48 lines")).toBeInTheDocument();
        expect(screen.getByRole("columnheader", { name: "Perfil" })).toBeInTheDocument();
        expect(screen.getByRole("cell", { name: "@aurora" })).toBeInTheDocument();
        const more = screen.getByRole("button", { name: "Show more" });
        expect(more).toHaveAttribute("aria-expanded", "false");
        fireEvent.click(more);
        expect(vm.togglePreview).toHaveBeenCalled();
    });

    it("shows lines of code as they are in the file", () => {
        renderTile({
            name: "a.ts",
            preview: {
                contents: {
                    kind: "code",
                    lines: [[{ text: "const", tone: "keyword" }, { text: " a;" }], [], [{ text: "a" }]],
                },
                hasMore: false,
                expanded: false,
            },
        });
        expect(screen.getByRole("group", { name: "Beginning of the file" }).textContent).toBe("const a;\n\na");
        expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    it("says when even the whole preview is not the whole file", () => {
        const preview = { contents: { kind: "text" as const, lines: [[{ text: "a" }]] }, hasMore: true, cutAt: 500 };
        renderTile({ preview: { ...preview, expanded: true } });
        expect(screen.getByText(/Only the first 500 lines/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
        expect(screen.getByRole("group")).toHaveAttribute("tabindex", "0");
    });
});
