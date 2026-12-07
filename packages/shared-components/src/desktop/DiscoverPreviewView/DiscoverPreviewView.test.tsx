/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import {
    DiscoverPreviewView,
    type DiscoverPreviewViewActions,
    type DiscoverPreviewViewSnapshot,
} from "./DiscoverPreviewView";
import { MockViewModel } from "../../core/viewmodel";

function makeVm(snapshot: Partial<DiscoverPreviewViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<DiscoverPreviewViewSnapshot>({
            entry: {
                roomId: "!games:example.org",
                name: "Video Games",
                memberCount: 3230,
                joined: false,
                origin: "games.example",
                language: "en",
            },
            isSpace: true,
            topic: "All things games. Rules at https://example.org/rules",
            channels: [
                { roomId: "!general", name: "general", kind: "text" },
                { roomId: "!lounge", name: "Lounge", kind: "voice" },
                { roomId: "!indie", name: "Indie", kind: "space" },
            ],
            moreChannels: 4,
            channelsStatus: "ready",
            canLookAround: true,
            askToJoin: false,
            report: "closed",
            reportReason: "",
            ...snapshot,
        }),
        {
            join: vi.fn(),
            lookAround: vi.fn(),
            close: vi.fn(),
            startReport: vi.fn(),
            cancelReport: vi.fn(),
            setReportReason: vi.fn(),
            sendReport: vi.fn(),
        } satisfies DiscoverPreviewViewActions,
    );
}

describe("DiscoverPreviewView", () => {
    it("describes the community and its channels", () => {
        render(<DiscoverPreviewView vm={makeVm()} />);
        expect(screen.getByRole("heading", { name: "Video Games" })).toBeInTheDocument();
        expect(screen.getByText("3,230 members")).toBeInTheDocument();
        expect(screen.getByText("Hosted on games.example")).toBeInTheDocument();
        expect(screen.getByText("English")).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "https://example.org/rules" })).toBeInTheDocument();
        expect(screen.getByText("general")).toBeInTheDocument();
        expect(screen.getByText("Lounge")).toBeInTheDocument();
        expect(screen.getByText("and 4 more")).toBeInTheDocument();
    });

    it("joins or looks around", async () => {
        const vm = makeVm();
        render(<DiscoverPreviewView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Look around" }));
        expect(vm.lookAround).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Join" }));
        expect(vm.join).toHaveBeenCalled();
    });

    it("asks to join rooms that need approval, and hides look around for private history", () => {
        render(<DiscoverPreviewView vm={makeVm({ askToJoin: true, canLookAround: false })} />);
        expect(screen.getByRole("button", { name: "Ask to join" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Look around" })).not.toBeInTheDocument();
    });

    it("explains when a Space's channels can only be seen after joining", () => {
        render(<DiscoverPreviewView vm={makeVm({ channelsStatus: "unavailable", channels: [] })} />);
        expect(screen.getByText("You'll see its channels once you join.")).toBeInTheDocument();
    });

    it("does not list channels for a single room", () => {
        render(<DiscoverPreviewView vm={makeVm({ isSpace: false, channels: [] })} />);
        expect(screen.queryByRole("heading", { name: "Channels" })).not.toBeInTheDocument();
    });

    it("starts a report", async () => {
        const vm = makeVm();
        render(<DiscoverPreviewView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Report" }));
        expect(vm.startReport).toHaveBeenCalled();
    });

    it("sends a report once it has a reason", async () => {
        const vm = makeVm({ report: "editing", reportReason: "spam" });
        const { rerender } = render(<DiscoverPreviewView vm={vm} />);
        expect(screen.getByRole("button", { name: "Send report" })).toBeDisabled();
        await userEvent.type(screen.getByRole("textbox", { name: "What's wrong with this community?" }), "!");
        expect(vm.setReportReason).toHaveBeenCalledWith("spam!");

        const ready = makeVm({ report: "editing", reportReason: "spam rooms" });
        rerender(<DiscoverPreviewView vm={ready} />);
        await userEvent.click(screen.getByRole("button", { name: "Send report" }));
        expect(ready.sendReport).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(ready.cancelReport).toHaveBeenCalled();
    });

    it("says when a report failed or was sent", async () => {
        const { rerender } = render(
            <DiscoverPreviewView vm={makeVm({ report: "failed", reportReason: "spam rooms" })} />,
        );
        expect(screen.getByRole("alert").textContent).toContain("couldn't be sent");
        const vm = makeVm({ report: "sent" });
        rerender(<DiscoverPreviewView vm={vm} />);
        expect(screen.getByRole("status").textContent).toContain("Your report was sent.");
        await userEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(vm.close).toHaveBeenCalled();
    });
});
