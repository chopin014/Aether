/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { RecoveryKitView, type RecoveryKitViewActions, type RecoveryKitViewSnapshot } from "./RecoveryKitView";
import { BaseViewModel } from "../../core/viewmodel";

const KEY = "EsTc 7nQ2 PGiF wKEA h9Lm 3RxV bZ4u YqJd 8sWe Nf6k Tc2H pM5r";

/** A view model whose snapshot the test can change. */
class TestViewModel extends BaseViewModel<RecoveryKitViewSnapshot, object> {
    public constructor(snapshot: RecoveryKitViewSnapshot) {
        super({}, snapshot);
    }

    public update(changes: Partial<RecoveryKitViewSnapshot>): void {
        this.snapshot.merge(changes);
    }
}

function makeVm(snapshot: Partial<RecoveryKitViewSnapshot> = {}) {
    return Object.assign(
        new TestViewModel({
            step: "intro",
            userId: "@maya:matrix.org",
            dateLabel: "4 Dec 2026",
            copied: false,
            savedFile: false,
            ...snapshot,
        }),
        {
            makeKey: vi.fn(),
            copy: vi.fn(),
            saveFile: vi.fn(),
            confirm: vi.fn(),
            remindLater: vi.fn(),
            retry: vi.fn(),
            close: vi.fn(),
        } satisfies RecoveryKitViewActions,
    );
}

/** The key as the card shows it, once every character has settled. */
function shownKey(): string {
    return screen.getByTestId("recoveryKey").textContent ?? "";
}

describe("RecoveryKitView", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("explains the recovery key and offers to make one", async () => {
        const vm = makeVm();
        render(<RecoveryKitView vm={vm} />);

        expect(screen.getByRole("dialog", { name: "Keep your messages yours, for good" })).toBeInTheDocument();
        expect(screen.getByText(/A recovery key unlocks them again/)).toBeInTheDocument();
        // The card is already there, blank until the key is made, and copying waits for the key.
        expect(screen.getByText("@maya:matrix.org")).toBeInTheDocument();
        expect(screen.queryByTestId("recoveryKey")).toBeNull();
        expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();

        await userEvent.click(screen.getByRole("button", { name: "Make my recovery key" }));
        expect(vm.makeKey).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Remind me later" }));
        expect(vm.remindLater).toHaveBeenCalled();
    });

    it("puts the kit off when Escape is pressed, but not while working", async () => {
        const vm = makeVm();
        render(<RecoveryKitView vm={vm} />);
        await userEvent.keyboard("{Escape}");
        expect(vm.remindLater).toHaveBeenCalledTimes(1);

        act(() => vm.update({ step: "creating" }));
        await userEvent.keyboard("{Escape}");
        expect(vm.remindLater).toHaveBeenCalledTimes(1);
    });

    it("shows that the key is being made", () => {
        render(<RecoveryKitView vm={makeVm({ step: "creating" })} />);
        const button = screen.getByRole("button", { name: "Making your key…" });
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute("aria-busy", "true");
        expect(screen.getByRole("button", { name: "Remind me later" })).toBeDisabled();
    });

    it("hands over the key on a card with the account and the day", async () => {
        const vm = makeVm({ step: "kit", recoveryKey: KEY });
        render(<RecoveryKitView vm={vm} />);

        expect(screen.getByRole("heading", { name: "Here's your recovery key" })).toBeInTheDocument();
        expect(screen.getByLabelText(`Recovery key: ${KEY}`)).toBeInTheDocument();
        expect(screen.getByText("@maya:matrix.org")).toBeInTheDocument();
        expect(screen.getByText("4 Dec 2026")).toBeInTheDocument();
        // The characters run through others, then settle on the key.
        await waitFor(() => expect(shownKey()).toBe(KEY.replaceAll(" ", "")), { timeout: 3000 });

        await userEvent.click(screen.getByRole("button", { name: "Copy" }));
        expect(vm.copy).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Save as file" }));
        expect(vm.saveFile).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "I've saved it somewhere safe" }));
        expect(vm.confirm).toHaveBeenCalled();

        act(() => vm.update({ copied: true, savedFile: true }));
        expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Saved" })).toBeInTheDocument();
    });

    it("shows the key at once when motion is reduced", () => {
        vi.spyOn(window, "matchMedia").mockImplementation(
            (query: string) =>
                ({
                    matches: query.includes("reduce"),
                    addEventListener: vi.fn(),
                    removeEventListener: vi.fn(),
                }) as unknown as MediaQueryList,
        );
        render(<RecoveryKitView vm={makeVm({ step: "kit", recoveryKey: KEY })} />);
        expect(shownKey()).toBe(KEY.replaceAll(" ", ""));
    });

    it("keeps the card up while recovery is turned on", () => {
        render(<RecoveryKitView vm={makeVm({ step: "confirming", recoveryKey: KEY })} />);
        expect(screen.getByRole("button", { name: "Locking it in…" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Save as file" })).toBeDisabled();
        expect(screen.getByLabelText(`Recovery key: ${KEY}`)).toBeInTheDocument();
    });

    it("moves from the offer to the card once the key is made", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const vm = makeVm();
        render(<RecoveryKitView vm={vm} />);
        act(() => vm.update({ step: "creating" }));
        act(() => vm.update({ step: "kit", recoveryKey: KEY }));
        // The offer leaves first, still busy.
        expect(screen.getByRole("button", { name: "Making your key…" })).toBeInTheDocument();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(400);
        });
        expect(screen.getByRole("heading", { name: "Here's your recovery key" })).toBeInTheDocument();
    });

    it("says recovery is on, and closes", async () => {
        const vm = makeVm({ step: "done", recoveryKey: KEY });
        render(<RecoveryKitView vm={vm} />);
        expect(screen.getByRole("heading", { name: "You're all set" })).toBeInTheDocument();
        // Recovery is on: the key is put away.
        expect(screen.queryByTestId("recoveryKey")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Done" }));
        expect(vm.close).toHaveBeenCalled();
        await userEvent.keyboard("{Escape}");
        expect(vm.remindLater).not.toHaveBeenCalled();
    });

    it("offers to try again when something fails", async () => {
        const vm = makeVm({ step: "error" });
        render(<RecoveryKitView vm={vm} />);
        expect(screen.getByRole("alert").textContent).toContain("save your recovery key. Check your connection");
        await userEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(vm.retry).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Remind me later" }));
        expect(vm.remindLater).toHaveBeenCalled();
    });
});
