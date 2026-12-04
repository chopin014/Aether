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
    DesktopProfileEditorView,
    type DesktopProfileEditorViewActions,
    type DesktopProfileEditorViewSnapshot,
} from "./DesktopProfileEditorView";
import { MockViewModel } from "../../core/viewmodel";

function makeVm(snapshot: Partial<DesktopProfileEditorViewSnapshot> = {}) {
    return Object.assign(
        new MockViewModel<DesktopProfileEditorViewSnapshot>({
            state: "ready",
            draft: {
                displayName: "Robin",
                pronouns: "",
                bio: "",
                statusEmoji: "",
                statusText: "",
                hasNameplateImage: false,
                nameStyle: { font: "default", effect: "none" },
                links: [],
                boardTitle: "",
                board: [],
                games: [],
                rotation: [],
                wantToPlay: [],
            },
            preview: { userId: "@robin:example.org", displayName: "Robin", roles: [] },
            hasBanner: false,
            hasAvatar: false,
            canSetDisplayName: true,
            canSetAvatar: true,
            tagOptions: [],
            dirty: false,
            saving: false,
            saved: false,
            tooLarge: false,
            maxLinks: 2,
            maxBoardItems: 2,
            maxGames: 12,
            maxRotation: 4,
            maxWantToPlay: 12,
            gameResults: [],
            ...snapshot,
        }),
        {
            update: vi.fn(),
            chooseAvatar: vi.fn(),
            removeAvatar: vi.fn(),
            chooseBanner: vi.fn(),
            removeBanner: vi.fn(),
            chooseNameplateImage: vi.fn(),
            surpriseName: vi.fn(),
            addLink: vi.fn(),
            updateLink: vi.fn(),
            removeLink: vi.fn(),
            addBoardItem: vi.fn(),
            updateBoardItem: vi.fn(),
            removeBoardItem: vi.fn(),
            searchGames: vi.fn(),
            addGame: vi.fn(),
            removeGame: vi.fn(),
            setGameComment: vi.fn(),
            toggleGameTag: vi.fn(),
            save: vi.fn(),
            reset: vi.fn(),
        } satisfies DesktopProfileEditorViewActions,
    );
}

describe("DesktopProfileEditorView", () => {
    it("explains why the editor is unavailable instead of showing dead controls", () => {
        const { rerender } = render(<DesktopProfileEditorView vm={makeVm({ state: "unsupported" })} />);
        expect(screen.getByRole("alert").textContent).toContain("does not support custom profile fields");
        expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
        rerender(<DesktopProfileEditorView vm={makeVm({ state: "read_only" })} />);
        expect(screen.getByRole("alert").textContent).toContain("manages your profile");
    });

    it("says the profile is public", () => {
        render(<DesktopProfileEditorView vm={makeVm()} />);
        expect(screen.getByText(/Your profile is public/)).toBeVisible();
    });

    it("sends typed fields and picked decorations to the view model", async () => {
        const vm = makeVm();
        render(<DesktopProfileEditorView vm={vm} />);
        await userEvent.type(screen.getByLabelText("Pronouns"), "x");
        expect(vm.update).toHaveBeenCalledWith({ pronouns: "x" });
        await userEvent.click(screen.getByRole("radio", { name: "Flame crown" }));
        expect(vm.update).toHaveBeenCalledWith({ decoration: "flame-crown" });
        await userEvent.click(screen.getByRole("radio", { name: "Moonlit" }));
        expect(vm.update).toHaveBeenCalledWith({ nameplate: "moonlit", hasNameplateImage: false });
    });

    it("only offers the save bar when there is something to say", async () => {
        const { rerender } = render(<DesktopProfileEditorView vm={makeVm()} />);
        expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
        const vm = makeVm({ dirty: true });
        rerender(<DesktopProfileEditorView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
        expect(vm.save).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Reset" }));
        expect(vm.reset).toHaveBeenCalled();
    });

    it("blocks saving a profile too large to store and reports save failures", () => {
        const { rerender } = render(<DesktopProfileEditorView vm={makeVm({ dirty: true, tooLarge: true })} />);
        expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
        expect(screen.getByRole("alert").textContent).toContain("too much in it");
        rerender(<DesktopProfileEditorView vm={makeVm({ dirty: true, error: "Nope" })} />);
        expect(screen.getByRole("alert").textContent).toContain("Nope");
    });

    it("stops offering new links and board items at the limit", () => {
        const link = { label: "", url: "", invalid: false };
        render(
            <DesktopProfileEditorView
                vm={makeVm({
                    draft: {
                        ...makeVm().getSnapshot().draft,
                        links: [
                            { id: "1", ...link },
                            { id: "2", ...link },
                        ],
                        board: [
                            { id: "1", title: "a", caption: "" },
                            { id: "2", title: "b", caption: "" },
                        ],
                    },
                })}
            />,
        );
        expect(screen.queryByRole("button", { name: "Add link" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Add picture" })).toBeNull();
    });

    it("marks an unusable link address", () => {
        render(
            <DesktopProfileEditorView
                vm={makeVm({
                    draft: {
                        ...makeVm().getSnapshot().draft,
                        links: [{ id: "1", label: "x", url: "javascript:alert(1)", invalid: true }],
                    },
                })}
            />,
        );
        expect(screen.getByLabelText("Address")).toHaveAttribute("aria-invalid", "true");
    });

    it("passes a chosen banner to the view model", async () => {
        const vm = makeVm();
        render(<DesktopProfileEditorView vm={vm} />);
        const file = new File(["x"], "banner.png", { type: "image/png" });
        const input = document.querySelectorAll<HTMLInputElement>("input[type=file]")[1];
        await userEvent.upload(input, file);
        expect(vm.chooseBanner).toHaveBeenCalledWith(file);
    });

    it("shows the draft in the live preview", () => {
        render(
            <DesktopProfileEditorView
                vm={makeVm({
                    preview: {
                        userId: "@robin:example.org",
                        displayName: "Preview Name",
                        roles: [],
                        bio: "Preview bio",
                        status: { emoji: "🎧", text: "Listening" },
                        appearance: { decoration: "halo", nameplate: { preset: "tides" } },
                    },
                })}
            />,
        );
        expect(screen.getByRole("heading", { name: "Preview Name" })).toBeVisible();
        expect(screen.getByText("Preview bio")).toBeVisible();
        expect(document.querySelector('[data-decoration="halo"]')).not.toBeNull();
        expect(document.querySelector('[data-nameplate="tides"]')).not.toBeNull();
    });

    it("follows a dragged colour at once but passes only a few of its steps to the editor, ending on the last", async () => {
        const vm = makeVm();
        render(<DesktopProfileEditorView vm={vm} />);
        const input = screen.getByLabelText("Primary") as HTMLInputElement;
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        vi.mocked(vm.update).mockClear();
        const steps = Array.from({ length: 30 }, (_, i) => `#${(i * 8).toString(16).padStart(2, "0")}2040`);
        for (const step of steps) {
            setValue.call(input, step);
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        expect(input.value).toBe(steps.at(-1));
        await vi.waitFor(() => expect(vm.update).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(vi.mocked(vm.update).mock.calls.length).toBeLessThan(5);
        expect(vm.update).toHaveBeenLastCalledWith({ theme: expect.objectContaining({ primary: steps.at(-1) }) });
    });

    it("picks games for a list from search results or by typing a name, and removes them", async () => {
        const vm = makeVm({
            draft: { ...makeVm().getSnapshot().draft, games: [{ id: "Q1", name: "Hades" }] },
            gameSearchList: "liked",
            gameResults: [
                { id: "Q1", name: "Hades" },
                { id: "Q2", name: "Hades II", steamAppId: "1145350" },
            ],
        });
        render(<DesktopProfileEditorView vm={vm} />);
        const search = screen.getByRole("textbox", { name: "Games I like" });
        await userEvent.type(search, "ha");
        expect(vm.searchGames).toHaveBeenLastCalledWith("ha", "liked");
        // Already chosen games are not offered again, and other pickers do not show these results.
        expect(screen.queryByRole("button", { name: "Hades" })).toBeNull();
        expect(screen.getAllByRole("listbox")).toHaveLength(1);
        await userEvent.click(screen.getByRole("button", { name: "Hades II" }));
        expect(vm.addGame).toHaveBeenLastCalledWith({ id: "Q2", name: "Hades II", steamAppId: "1145350" }, "liked");
        await userEvent.type(screen.getByRole("textbox", { name: "Want to play" }), "My indie game");
        await userEvent.click(screen.getByRole("button", { name: "Add “My indie game”" }));
        expect(vm.addGame).toHaveBeenLastCalledWith({ name: "My indie game" }, "want");
        await userEvent.click(screen.getByRole("button", { name: "Remove Hades" }));
        expect(vm.removeGame).toHaveBeenCalledWith(0, "liked");
    });

    it("edits the favourite game's comment and tags", async () => {
        const vm = makeVm({
            draft: {
                ...makeVm().getSnapshot().draft,
                favouriteGame: { name: "Factorio", comment: "", tags: ["expert"] },
            },
        });
        render(<DesktopProfileEditorView vm={vm} />);
        await userEvent.type(screen.getByRole("textbox", { name: "Comment on Factorio" }), "G");
        expect(vm.setGameComment).toHaveBeenLastCalledWith("favourite", 0, "G");
        expect(screen.getByRole("button", { name: "Expert", pressed: true })).toBeVisible();
        await userEvent.click(screen.getByRole("button", { name: "Obsessed", pressed: false }));
        expect(vm.toggleGameTag).toHaveBeenLastCalledWith("favourite", 0, "obsessed");
        // With a favourite chosen, its picker is gone.
        expect(screen.queryByRole("textbox", { name: "Favourite game" })).toBeNull();
    });
});
