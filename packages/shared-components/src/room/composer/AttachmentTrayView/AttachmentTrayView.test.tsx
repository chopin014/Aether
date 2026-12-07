/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../../core/viewmodel";
import {
    AttachmentTrayView,
    type AttachmentTrayViewActions,
    type AttachmentTrayViewSnapshot,
    type PendingAttachment,
} from "./AttachmentTrayView";

class TestAttachmentTrayViewModel extends MockViewModel<AttachmentTrayViewSnapshot> {
    public removeAttachment = vi.fn<AttachmentTrayViewActions["removeAttachment"]>();
    public openAttachment = vi.fn<AttachmentTrayViewActions["openAttachment"]>();
}

const photo: PendingAttachment = { id: "a", name: "photo.png", size: 2048, kind: "image", previewUrl: "blob:photo" };
const notes: PendingAttachment = { id: "b", name: "notes.txt", size: 12, kind: "file" };

describe("AttachmentTrayView", () => {
    it("shows nothing while the tray is empty", () => {
        const { container } = render(<AttachmentTrayView vm={new TestAttachmentTrayViewModel({ attachments: [] })} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("lists each waiting file with a preview and its name, but not its size", () => {
        render(<AttachmentTrayView vm={new TestAttachmentTrayViewModel({ attachments: [photo, notes] })} />);

        const tray = screen.getByRole("list", { name: "2 files to send" });
        expect(tray.querySelectorAll("li")).toHaveLength(2);
        expect(tray.querySelector("img")).toHaveAttribute("src", "blob:photo");
        expect(screen.getByText("photo.png")).toBeInTheDocument();
        expect(screen.getByText("notes.txt")).toBeInTheDocument();
        expect(screen.queryByText("2 KB")).not.toBeInTheDocument();
    });

    it("takes a file out when its remove button is pressed", () => {
        const vm = new TestAttachmentTrayViewModel({ attachments: [photo, notes] });
        render(<AttachmentTrayView vm={vm} />);

        fireEvent.click(screen.getByRole("button", { name: "Remove notes.txt" }));

        expect(vm.removeAttachment).toHaveBeenCalledWith("b");
    });

    it("opens a waiting image when its picture is clicked", () => {
        const vm = new TestAttachmentTrayViewModel({ attachments: [photo, notes] });
        render(<AttachmentTrayView vm={vm} />);

        fireEvent.click(screen.getByRole("button", { name: "View photo.png" }));

        expect(vm.openAttachment).toHaveBeenCalledWith("a");
        // Other files have nothing to open.
        expect(screen.queryByRole("button", { name: "View notes.txt" })).not.toBeInTheDocument();
    });

    it("says when a folder or a big file will be sent from this computer", () => {
        const modpack: PendingAttachment = { id: "c", name: "Modpack", size: 4096, kind: "folder", direct: true };
        render(<AttachmentTrayView vm={new TestAttachmentTrayViewModel({ attachments: [modpack, notes] })} />);

        const [first, second] = screen.getAllByRole("listitem");
        expect(first).toHaveTextContent("ModpackSent from your computer");
        expect(second).not.toHaveTextContent("Sent from your computer");
    });
});
