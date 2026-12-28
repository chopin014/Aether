import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { FileCard, FileCardLink, FileCardProgress } from ".";
import { FileSheet } from "./FileSheet";

describe("FileCard", () => {
    it("keeps the end of a long name, and all of it for whoever asks", () => {
        const name = "Sales report of the second half, reviewed v12.docx";
        render(<FileCard name={name} status="312 KB" />);

        expect(screen.getByText(name)).toBeInTheDocument();
        expect(screen.getByTitle(name).lastElementChild).toHaveAttribute("data-text", "v12.docx");
    });

    it("does not split a character in two", () => {
        render(<FileCard name="🪐🌌🪐.zip" status="1 KB" />);
        const [, start, end] = screen.getByTitle("🪐🌌🪐.zip").children;
        expect(`${start.getAttribute("data-text")}|${end.getAttribute("data-text")}`).toBe("🪐🌌🪐.|zip");
    });

    it("reads changes out, but not ones that come many times a second", () => {
        const { rerender } = render(<FileCard name="a.zip" status="Downloaded" />);
        expect(screen.getByText("Downloaded").parentElement).toHaveAttribute("aria-live", "polite");
        rerender(<FileCard name="a.zip" status="1 of 2 MB" ticking />);
        expect(screen.getByText("1 of 2 MB").parentElement).toHaveAttribute("aria-live", "off");
    });

    it("has links in its line", () => {
        const onClick = vi.fn();
        render(<FileCard name="a.zip" status="Paused" links={<FileCardLink onClick={onClick}>Cancel</FileCardLink>} />);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(onClick).toHaveBeenCalled();
    });
});

describe("FileCardProgress", () => {
    it("says how far along it is, and can be stopped", () => {
        const onClick = vi.fn();
        const { rerender } = render(
            <FileCardProgress label="Cancel" progress={0.634} onClick={onClick}>
                x
            </FileCardProgress>,
        );
        expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "63");
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(onClick).toHaveBeenCalled();

        rerender(
            <FileCardProgress label="Downloading" progress={null}>
                x
            </FileCardProgress>,
        );
        expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
        expect(screen.queryByRole("button")).toBeNull();
    });
});

describe("FileSheet", () => {
    it.each([
        ["a.csv", "table"],
        ["a.ts", "code"],
        ["a.zip", "archive"],
        ["a.mp4", "video"],
        ["a.mp3", "audio"],
        ["a.png", "image"],
        ["a.pdf", "document"],
    ])("shows what %s is", (name, kind) => {
        const { container } = render(<FileSheet name={name} />);
        expect(container.querySelector("svg")).toHaveAttribute("data-kind", kind);
        expect(container).toHaveTextContent(name.slice(2).toUpperCase());
    });

    it("shows a folder as a folder", () => {
        const { container } = render(<FileSheet name="Mods.zip" folder />);
        expect(container.querySelector("svg")).not.toHaveAttribute("data-kind");
        expect(container).toHaveTextContent("");
    });
});
