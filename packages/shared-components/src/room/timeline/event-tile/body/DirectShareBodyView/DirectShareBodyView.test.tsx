/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { MockViewModel } from "../../../../../core/viewmodel";
import {
    DirectShareBodyView,
    type DirectShareBodyState,
    type DirectShareBodyViewActions,
    type DirectShareBodyViewSnapshot,
} from "./DirectShareBodyView";

class TestViewModel extends MockViewModel<DirectShareBodyViewSnapshot> implements DirectShareBodyViewActions {
    public download = vi.fn();
    public pause = vi.fn();
    public resume = vi.fn();
    public cancel = vi.fn();
    public retry = vi.fn();
    public open = vi.fn();
    public showInFolder = vi.fn();
    public stopSharing = vi.fn();
    public explain = vi.fn();
}

const GB = 1024 * 1024 * 1024;

function renderCard(state: DirectShareBodyState, overrides: Partial<DirectShareBodyViewSnapshot> = {}): TestViewModel {
    const vm = new TestViewModel({
        name: "Create: Above and Beyond",
        kind: "folder",
        size: 2 * GB,
        fileCount: 294,
        mine: false,
        sharerName: "Alice",
        peopleWithIt: 0,
        helping: false,
        state,
        ...overrides,
    });
    render(<DirectShareBodyView vm={vm} />);
    return vm;
}

describe("DirectShareBodyView", () => {
    it("offers the download, saying whose computer it comes from", () => {
        const vm = renderCard({ kind: "ready" }, { peopleWithIt: 2 });

        expect(screen.getByText("Create: Above and Beyond")).toBeInTheDocument();
        expect(screen.getByText("Folder · 294 files · 2 GB")).toBeInTheDocument();
        expect(screen.getByText("Shared from Alice's computer")).toBeInTheDocument();
        expect(screen.getByText("2 people have it")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        expect(vm.download).toHaveBeenCalled();
    });

    it("shows a download's progress, speed, time left and sources", () => {
        const vm = renderCard({
            kind: "downloading",
            done: 0.5 * GB,
            rate: 50 * 1024 * 1024,
            eta: 125,
            sources: ["Alice", "Bob"],
            localNetwork: true,
        });

        expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
        expect(screen.getByText("512 MB of 2 GB · 50 MB/s · about 2 minutes left")).toBeInTheDocument();
        expect(screen.getByText(/From Alice and 1 other/)).toBeInTheDocument();
        expect(screen.getByText("On your network")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        expect(vm.pause).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Cancel download" }));
        expect(vm.cancel).toHaveBeenCalled();
    });

    it("rounds the last seconds up to fives", () => {
        renderCard({ kind: "downloading", done: GB, rate: 1, eta: 12, sources: [], localNetwork: false });

        expect(screen.getByText(/15 seconds left/)).toBeInTheDocument();
        expect(screen.getByText("From Alice")).toBeInTheDocument();
    });

    it("resumes a paused download", () => {
        const vm = renderCard({ kind: "paused", done: GB });

        expect(screen.getByText("Paused · 1 GB of 2 GB")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Resume" }));
        expect(vm.resume).toHaveBeenCalled();
    });

    it("opens a finished download, or shows it in its folder", () => {
        const vm = renderCard({ kind: "complete", uploading: 0 }, { helping: true });

        expect(screen.getByText("Downloaded")).toBeInTheDocument();
        expect(screen.getByText("You're helping share it while Aether is open")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Open" }));
        expect(vm.open).toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Show in folder" }));
        expect(vm.showInFolder).toHaveBeenCalled();
    });

    it("says when a finished download is being shared on", () => {
        renderCard({ kind: "complete", uploading: 3 });

        expect(screen.getByText("Sharing it with 3 people now")).toBeInTheDocument();
    });

    it("lets the sharer stop sharing", () => {
        const vm = renderCard({ kind: "sharing", downloading: 2, rate: 3 * 1024 * 1024 }, { mine: true });

        expect(screen.getByText("Sending to 2 people · 3 MB/s")).toBeInTheDocument();
        expect(screen.getByText("Keep Aether running so people can download it")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
        expect(vm.stopSharing).toHaveBeenCalled();
    });

    it("explains why a computer can't be reached", () => {
        const vm = renderCard({ kind: "unreachable" });

        expect(
            screen.getByText("Can't reach Alice's computer from this network yet. Still trying…"),
        ).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Why?" }));
        expect(vm.explain).toHaveBeenCalled();
    });

    it("says how much space is missing, and retries", () => {
        const vm = renderCard({ kind: "no_space", needed: 2 * GB, free: 0.5 * GB });

        expect(screen.getByText("Not enough space: it needs 2 GB and 512 MB is free.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(vm.retry).toHaveBeenCalled();
    });

    it.each<[DirectShareBodyState, Partial<DirectShareBodyViewSnapshot>, string]>([
        [{ kind: "stopped" }, {}, "Alice stopped sharing this."],
        [{ kind: "stopped" }, { mine: true }, "You stopped sharing this."],
        [{ kind: "changed" }, {}, "Alice changed these files after sharing them, so they can't be downloaded."],
        [{ kind: "connecting" }, {}, "Connecting to Alice's computer…"],
        [{ kind: "connecting", to: ["Bob"] }, {}, "Connecting to Bob's computer…"],
        [{ kind: "connecting", to: ["Bob", "Carol", "Dan"] }, {}, "Connecting to Bob and 2 others…"],
        [{ kind: "waiting" }, {}, "Waiting for Alice to come online"],
        [{ kind: "waiting" }, { peopleWithIt: 2 }, "Waiting for someone who has it to come online"],
        [{ kind: "checking" }, {}, "Checking every file…"],
        [{ kind: "error" }, {}, "Something went wrong with this download."],
        [{ kind: "unsupported" }, {}, "Shared from Alice's computer. Open Aether for desktop to download it."],
    ])("says what is happening: %o", (state, overrides, text) => {
        renderCard(state, overrides);
        expect(screen.getByText(text)).toBeInTheDocument();
    });

    it("shows a single file's size and an archive icon", () => {
        renderCard({ kind: "ready" }, { name: "world-backup.zip", kind: "file", size: 64 * 1024 * 1024 });

        expect(screen.getByText("64 MB")).toBeInTheDocument();
    });
});
