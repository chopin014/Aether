/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import {
    DesktopContactsView,
    DesktopHomeNavigationView,
    type DesktopContactsViewSnapshot,
    type DesktopContactsViewActions,
} from "./DesktopContactsView";
import { MockViewModel } from "../../core/viewmodel";

function makeVm(snapshot: Partial<DesktopContactsViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<DesktopContactsViewSnapshot>({
            tab: "all",
            query: "",
            contacts: [{ userId: "@bob:example.org", name: "Bob", roomId: "!dm:example.org", presence: "online" }],
            onlineContacts: [],
            pendingCount: 0,
            busyIds: [],
            ...snapshot,
        }),
        {
            setTab: vi.fn(),
            setQuery: vi.fn(),
            openHome: vi.fn(),
            startChat: vi.fn(),
            openConversation: vi.fn(),
            viewProfile: vi.fn(),
            acceptInvitation: vi.fn(),
            declineInvitation: vi.fn(),
            unblock: vi.fn(),
        } satisfies DesktopContactsViewActions,
    );
}

describe("DesktopContactsView", () => {
    it("keeps the header's tabs clear of the buttons beside them in a narrow window", async () => {
        await page.viewport(1024, 768);
        render(
            <div style={{ width: "300px", height: "400px" }}>
                <DesktopContactsView vm={makeVm()} />
            </div>,
        );
        const tabs = screen.getByRole("navigation", { name: "Friends" });
        const newMessage = screen.getByRole("button", { name: "New message" });
        // Whatever doesn't fit scrolls within the tabs instead of running on under the new message button and the
        // window controls, and the title gives up its word to make room.
        const overflowing = tabs.scrollWidth > tabs.clientWidth;
        expect(overflowing && getComputedStyle(tabs).overflowX === "visible").toBe(false);
        expect(screen.getByText("Friends")).not.toBeVisible();
        expect(tabs.getBoundingClientRect().right).toBeLessThanOrEqual(newMessage.getBoundingClientRect().left);
    });

    it.each([
        [300, false],
        [900, true],
    ])("in a %ipx header, shows the add friend label: %s", async (width, labelShown) => {
        await page.viewport(1024, 768);
        render(
            <div style={{ width: `${width}px`, height: "400px" }}>
                <DesktopContactsView vm={makeVm()} />
            </div>,
        );
        // Narrow, the button keeps only its icon, and its name is still read out.
        const addFriend = screen.getByRole("button", { name: "Add Friend" });
        const label = within(addFriend).getByText("Add Friend");
        expect(label.getBoundingClientRect().width > 1).toBe(labelShown);
        expect(getComputedStyle(addFriend.querySelector("svg")!).display === "none").toBe(labelShown);
    });

    it.each([
        ["online", "Online"],
        ["unavailable", "Idle"],
        ["offline", "Offline"],
    ] as const)("shows the shared %s presence badge and label", (presence, label) => {
        render(
            <DesktopContactsView
                vm={makeVm({
                    contacts: [{ userId: "@bob:example.org", name: "Bob", presence }],
                })}
            />,
        );
        const profile = screen.getByRole("button", { name: "Profile Bob" });
        expect(within(profile).getByText(label)).toBeVisible();
        expect(profile.querySelector("svg[data-presence]")).toHaveAttribute("data-presence", presence);
        if (presence === "offline") {
            expect(profile.querySelector("svg circle")).toHaveAttribute("fill", "none");
        }
    });

    it("uses the real user ID for message and profile actions", async () => {
        const vm = makeVm();
        render(<DesktopContactsView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Message" }));
        expect(vm.openConversation).toHaveBeenCalledWith("@bob:example.org");
        await userEvent.click(screen.getByRole("button", { name: "Profile Bob" }));
        expect(vm.viewProfile).toHaveBeenCalledWith("@bob:example.org");
    });
    it("changes tabs, searches and opens contact creation", async () => {
        const vm = makeVm();
        render(<DesktopContactsView vm={vm} />);
        const navigation = screen.getByRole("navigation", { name: "Friends" });
        await userEvent.click(within(navigation).getByRole("button", { name: "Pending" }));
        expect(vm.setTab).toHaveBeenCalledWith("pending");
        await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "b");
        expect(vm.setQuery).toHaveBeenCalledWith("b");
        await userEvent.click(screen.getByRole("button", { name: "Add Friend" }));
        expect(vm.startChat).toHaveBeenCalledOnce();
    });
    it("accepts or ignores actual room invitations and does not offer messaging for them", async () => {
        const vm = makeVm({
            tab: "pending",
            pendingCount: 1,
            contacts: [
                {
                    userId: "@bob:example.org",
                    name: "Bob",
                    presence: "offline",
                    invited: true,
                    roomId: "!invite:example.org",
                },
            ],
        });
        render(<DesktopContactsView vm={vm} />);
        expect(screen.queryByRole("button", { name: "Message" })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Accept" }));
        expect(vm.acceptInvitation).toHaveBeenCalledWith("!invite:example.org");
        await userEvent.click(screen.getByRole("button", { name: "Ignore" }));
        expect(vm.declineInvitation).toHaveBeenCalledWith("!invite:example.org");
    });
    it("disables pending actions until the server operation completes and displays errors", () => {
        render(
            <DesktopContactsView
                vm={makeVm({
                    error: "Connection failed",
                    busyIds: ["!invite:example.org"],
                    contacts: [
                        {
                            userId: "@bob:example.org",
                            name: "Bob",
                            presence: "offline",
                            invited: true,
                            roomId: "!invite:example.org",
                        },
                    ],
                })}
            />,
        );
        expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
        expect(screen.getByRole("alert")).toHaveTextContent("Connection failed");
    });
    it("unblocks actual ignored users", async () => {
        const vm = makeVm({
            tab: "blocked",
            contacts: [{ userId: "@bob:example.org", name: "Bob", presence: "offline", blocked: true }],
        });
        render(<DesktopContactsView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Unblock" }));
        expect(vm.unblock).toHaveBeenCalledWith("@bob:example.org");
    });
    it("shows an empty state without inventing contact activity", () => {
        render(<DesktopContactsView vm={makeVm({ contacts: [] })} />);
        expect(screen.getByText("No one is here yet.")).toBeVisible();
        expect(screen.getByText("It’s quiet for now…")).toBeInTheDocument();
    });
    it("keeps Home and new direct messages accessible from the sidebar", async () => {
        const vm = makeVm({ pendingCount: 2 });
        render(<DesktopHomeNavigationView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Friends 2" }));
        expect(vm.openHome).toHaveBeenCalledOnce();
        await userEvent.click(screen.getByRole("button", { name: "New message" }));
        expect(vm.startChat).toHaveBeenCalledOnce();
    });
});
