/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import {
    ArrivalUnlockPanel,
    type ArrivalUnlockViewActions,
    type ArrivalUnlockViewSnapshot,
} from "./ArrivalUnlockPanel";
import { BaseViewModel } from "../../core/viewmodel";

class TestViewModel extends BaseViewModel<ArrivalUnlockViewSnapshot, object> {
    public constructor(snapshot: ArrivalUnlockViewSnapshot) {
        super({}, snapshot);
    }

    public update(changes: Partial<ArrivalUnlockViewSnapshot>): void {
        this.snapshot.merge(changes);
    }
}

function makeVm(snapshot: Partial<ArrivalUnlockViewSnapshot> = {}) {
    return Object.assign(
        new TestViewModel({
            step: "choose",
            canUseDevice: true,
            canUseKey: true,
            canSkip: true,
            checkingKey: false,
            emoji: [],
            ...snapshot,
        }),
        {
            useDevice: vi.fn(),
            useKey: vi.fn(),
            submitKey: vi.fn(),
            confirmEmoji: vi.fn(),
            rejectEmoji: vi.fn(),
            back: vi.fn(),
            cantConfirm: vi.fn(),
            skip: vi.fn(),
            confirmSkip: vi.fn(),
            finish: vi.fn(),
        } satisfies ArrivalUnlockViewActions,
    );
}

/** Lets the old step's words leave and the new ones arrive. */
async function nextStep(): Promise<void> {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
    });
}

describe("ArrivalUnlockPanel", () => {
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("offers both ways to confirm it's you, and the ways out", async () => {
        const vm = makeVm();
        render(<ArrivalUnlockPanel vm={vm} />);
        expect(screen.getByRole("heading", { name: "Unlock your messages" })).toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: /Use another device/ }));
        expect(vm.useDevice).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: /Use your recovery key/ }));
        expect(vm.useKey).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "I can't do either" }));
        expect(vm.cantConfirm).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Do this later" }));
        expect(vm.skip).toHaveBeenCalled();
    });

    it("explains a way that isn't available, and hides skipping when it's not allowed", () => {
        render(<ArrivalUnlockPanel vm={makeVm({ canUseDevice: false, canUseKey: false, canSkip: false })} />);
        expect(screen.getByRole("button", { name: /Use another device/ })).toBeDisabled();
        expect(screen.getByText("You're not signed in anywhere else.")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Use your recovery key/ })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Do this later" })).not.toBeInTheDocument();
    });

    it("takes the recovery key and says when it's wrong", async () => {
        const vm = makeVm({ step: "key" });
        render(<ArrivalUnlockPanel vm={vm} />);
        const unlock = screen.getByRole("button", { name: "Unlock" });
        expect(unlock).toBeDisabled();

        await userEvent.type(screen.getByLabelText("Recovery key"), "  EsTc abcd  ");
        await userEvent.click(unlock);
        expect(vm.submitKey).toHaveBeenCalledWith("EsTc abcd");

        act(() => vm.update({ keyError: "wrong" }));
        expect(screen.getByRole("alert").textContent).toMatch(/That key doesn.t match this account/);
        expect(screen.getByLabelText("Recovery key")).toHaveAttribute("aria-invalid", "true");
    });

    it("waits for the other device, then compares emoji", async () => {
        const vm = makeVm({ step: "device" });
        render(<ArrivalUnlockPanel vm={vm} />);
        expect(screen.getByText("Waiting for your other device…")).toBeInTheDocument();

        act(() => vm.update({ step: "compare", emoji: ["🐶", "🔑", "🚀", "🌵", "🎸", "☂️", "🐶"] }));
        await nextStep();
        expect(screen.getByRole("heading", { name: "Do these match?" })).toBeInTheDocument();
        expect(screen.getAllByRole("listitem")).toHaveLength(7);
        expect(screen.getByText("Rocket")).toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: "They match" }));
        expect(vm.confirmEmoji).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "They don't match" }));
        expect(vm.rejectEmoji).toHaveBeenCalled();
    });

    it("says why the other device stopped", () => {
        render(<ArrivalUnlockPanel vm={makeVm({ deviceProblem: "mismatch" })} />);
        expect(screen.getByRole("alert").textContent).toMatch(/The emoji didn.t match/);
    });

    it("makes sure before leaving messages locked", async () => {
        const vm = makeVm({ step: "confirm_skip" });
        render(<ArrivalUnlockPanel vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
        expect(vm.confirmSkip).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Unlock now" }));
        expect(vm.back).toHaveBeenCalled();
    });

    it("shows it's unlocked for a moment, then carries on", async () => {
        const vm = makeVm({ step: "unlocking" });
        render(<ArrivalUnlockPanel vm={vm} />);
        expect(screen.getByText("Unlocking your messages…")).toBeInTheDocument();

        act(() => vm.update({ step: "unlocked" }));
        await nextStep();
        expect(screen.getByRole("heading", { name: "Unlocked." })).toBeInTheDocument();
        expect(vm.finish).not.toHaveBeenCalled();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(1600);
        });
        expect(vm.finish).toHaveBeenCalledTimes(1);
    });
});
