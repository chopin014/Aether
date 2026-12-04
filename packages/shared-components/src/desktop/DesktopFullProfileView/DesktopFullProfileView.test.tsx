/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import {
    DesktopFullProfileView,
    type DesktopFullProfileViewActions,
    type DesktopFullProfileViewSnapshot,
} from "./DesktopFullProfileView";
import { MockViewModel } from "../../core/viewmodel";

function makeVm(snapshot: Partial<DesktopFullProfileViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<DesktopFullProfileViewSnapshot>({
            userId: "@robin:example.org",
            displayName: "Robin",
            presence: "unavailable",
            roles: [{ key: "admin", label: "Admin" }],
            isMe: false,
            canMessage: true,
            canVerify: true,
            isVerified: false,
            canMention: false,
            isIgnored: false,
            canModerate: false,
            memberSince: { text: "May 3, 2026", datetime: "2026-05-03T10:00:00.000Z" },
            verification: { verified: false, deviceCount: 2 },
            mutualRooms: { state: "ready", items: [{ id: "!a:example.org", name: "general" }] },
            mutualSpaces: [{ id: "!s:example.org", name: "Aether HQ" }],
            ...snapshot,
        }),
        {
            message: vi.fn(),
            verify: vi.fn(),
            mention: vi.fn(),
            copyLink: vi.fn(),
            toggleIgnore: vi.fn(),
            moderate: vi.fn(),
            openRoom: vi.fn(),
            retryMutualRooms: vi.fn(),
            setNote: vi.fn(),
            editProfile: vi.fn(),
            close: vi.fn(),
        } satisfies DesktopFullProfileViewActions,
    );
}

/** Compound's spacing scale, which the test page does not load. */
const SPACING = Object.fromEntries(
    [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16].map((n) => [`--cpd-space-${String(n).replace(".", "-")}x`, `${n * 4}px`]),
) as React.CSSProperties;

describe("DesktopFullProfileView", () => {
    it("shows identity, membership date and verification state", () => {
        render(<DesktopFullProfileView vm={makeVm()} />);
        expect(screen.getByRole("heading", { name: "Robin" })).toBeVisible();
        expect(screen.getByText("May 3, 2026")).toHaveAttribute("datetime", "2026-05-03T10:00:00.000Z");
        expect(screen.getByText("Not verified · 2 sessions")).toBeVisible();
        expect(screen.getByRole("img", { name: "Away" })).toBeInTheDocument();
    });

    it("omits sections that have no real data", () => {
        render(<DesktopFullProfileView vm={makeVm({ memberSince: undefined, verification: undefined })} />);
        expect(screen.queryByText("Member since")).toBeNull();
        expect(screen.queryByText("Verification")).toBeNull();
    });

    it("opens a mutual room and switches to the spaces tab with the keyboard", async () => {
        const vm = makeVm();
        render(<DesktopFullProfileView vm={vm} />);
        expect(screen.getByRole("tab", { name: "1 mutual room", selected: true })).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: /general/ }));
        expect(vm.openRoom).toHaveBeenCalledWith("!a:example.org");
        screen.getByRole("tab", { name: "1 mutual room" }).focus();
        await userEvent.keyboard("{ArrowRight}");
        expect(screen.getByRole("tab", { name: "1 mutual server", selected: true })).toHaveFocus();
        expect(screen.getByRole("button", { name: /Aether HQ/ })).toBeVisible();
        expect(screen.getByText("Based on the server members this client has loaded.")).toBeVisible();
    });

    it("hides the mutual rooms tab when the server cannot provide them", () => {
        render(<DesktopFullProfileView vm={makeVm({ mutualRooms: { state: "unsupported", items: [] } })} />);
        expect(screen.queryByRole("tab", { name: /mutual room/ })).toBeNull();
        expect(screen.getByRole("tab", { name: "1 mutual server", selected: true })).toBeVisible();
    });

    it("reports a mutual rooms failure with a retry", async () => {
        const vm = makeVm({ mutualRooms: { state: "error", items: [] } });
        render(<DesktopFullProfileView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Retry" }));
        expect(vm.retryMutualRooms).toHaveBeenCalled();
    });

    it("forwards message and close, and shows no shared tabs for yourself", async () => {
        const vm = makeVm();
        const { rerender } = render(<DesktopFullProfileView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Message" }));
        await userEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(vm.message).toHaveBeenCalledWith("");
        expect(vm.close).toHaveBeenCalled();
        rerender(<DesktopFullProfileView vm={makeVm({ isMe: true, canMessage: false })} />);
        expect(screen.queryByRole("tablist")).toBeNull();
        expect(screen.getByText("This is your own profile.")).toBeVisible();
    });

    it("shows the board first and always shows where a link really goes", async () => {
        render(
            <DesktopFullProfileView
                vm={makeVm({
                    board: { title: "Games I like", items: [{ id: "1", title: "Squad", caption: "brrr" }] },
                    links: [{ url: "https://evil.example/", label: "My bank", host: "evil.example" }],
                })}
            />,
        );
        expect(screen.getByRole("tab", { name: "Games I like", selected: true })).toBeVisible();
        expect(screen.getByText("Squad")).toBeVisible();
        const link = screen.getByRole("link", { name: /My bank/ });
        expect(link.textContent).toContain("evil.example");
        expect(link).toHaveAttribute("rel", "noreferrer noopener");
    });

    it("saves a private note when focus leaves it, but only if it changed", async () => {
        const vm = makeVm({ note: "" });
        render(<DesktopFullProfileView vm={vm} />);
        const note = screen.getByLabelText(/only you and your homeserver/);
        await userEvent.click(note);
        await userEvent.tab();
        expect(vm.setNote).not.toHaveBeenCalled();
        await userEvent.type(note, "met at FOSDEM");
        await userEvent.tab();
        expect(vm.setNote).toHaveBeenCalledWith("met at FOSDEM");
    });

    it("offers editing on your own profile and no note about yourself", async () => {
        const vm = makeVm({ isMe: true, canMessage: false, note: "" });
        render(<DesktopFullProfileView vm={vm} />);
        expect(screen.queryByLabelText(/only you and your homeserver/)).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Edit profile" }));
        expect(vm.editProfile).toHaveBeenCalled();
    });

    it("opens on what the person is doing and joins their voice channel", async () => {
        const vm = makeVm({
            activity: {
                kind: "voice",
                roomId: "!voice:example.org",
                channelName: "Lounge",
                spaceName: "Aether HQ",
                count: 2,
                people: [{ id: "@robin:example.org", name: "Robin" }],
            },
        });
        render(<DesktopFullProfileView vm={vm} />);
        expect(screen.getByRole("tab", { name: "Activity", selected: true })).toBeVisible();
        expect(screen.getByText("Lounge")).toBeVisible();
        expect(screen.getByText(/in Aether HQ/)).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Join voice channel" }));
        expect(vm.openRoom).toHaveBeenCalledWith("!voice:example.org");
    });

    it("says so when the person is not doing anything", async () => {
        render(<DesktopFullProfileView vm={makeVm()} />);
        await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
        expect(screen.getByText("Robin isn't doing anything right now")).toBeVisible();
    });

    it("keeps the activity and games slots mounted out of sight so they can report what they hold", () => {
        const activityProbe = vi.fn();
        const gamesProbe = vi.fn();
        const Probe = ({ onMount }: { onMount: () => void }): JSX.Element => {
            React.useEffect(onMount, [onMount]);
            return <span>probe</span>;
        };
        render(
            <DesktopFullProfileView
                vm={makeVm()}
                activitySlot={<Probe onMount={activityProbe} />}
                gamesSlot={<Probe onMount={gamesProbe} />}
            />,
        );
        expect(activityProbe).toHaveBeenCalled();
        expect(gamesProbe).toHaveBeenCalled();
        expect(screen.queryByRole("tab", { name: "Board" })).toBeNull();
    });

    it("offers the board for games alone and opens on it", () => {
        render(
            <DesktopFullProfileView
                vm={makeVm()}
                hasGamesSlotContent
                gamesSlot={<section aria-label="Favourite game">Hades</section>}
            />,
        );
        expect(screen.getByRole("tab", { name: "Board", selected: true })).toBeVisible();
        expect(screen.getByRole("region", { name: "Favourite game" })).toBeVisible();
    });

    it("shows what a playing person is doing even when it is not a voice call", async () => {
        render(
            <DesktopFullProfileView
                vm={makeVm()}
                hasActivitySlotContent
                activitySlot={<section aria-label="Playing">Factorio</section>}
            />,
        );
        await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
        expect(screen.getByRole("region", { name: "Playing" })).toBeVisible();
    });

    it("sets the presence dot on the edge of the avatar, as Discord does", () => {
        // The test page has none of Compound's spacing tokens, so the ones the layout uses are given here.
        render(
            <div style={SPACING}>
                <DesktopFullProfileView vm={makeVm()} />
            </div>,
        );
        const dot = screen.getByRole("img", { name: "Away" }).getBoundingClientRect();
        // The box that holds the avatar is exactly the avatar's size.
        const avatar = document.querySelector('[class*="avatarBox"]')!.getBoundingClientRect();
        const distance = Math.hypot(
            dot.x + dot.width / 2 - (avatar.x + avatar.width / 2),
            dot.y + dot.height / 2 - (avatar.y + avatar.height / 2),
        );
        expect(avatar.width).toBeCloseTo(120, 0);
        expect(Math.abs(distance - 120 / 2)).toBeLessThan(2);
    });
});
