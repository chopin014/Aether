/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { ArrivalView, type ArrivalViewActions, type ArrivalViewSnapshot } from "./ArrivalView";
import { BaseViewModel } from "../../core/viewmodel";

/** A view model whose snapshot the test can change. */
class TestViewModel extends BaseViewModel<ArrivalViewSnapshot, object> {
    public constructor(snapshot: ArrivalViewSnapshot) {
        super({}, snapshot);
    }

    public update(changes: Partial<ArrivalViewSnapshot>): void {
        this.snapshot.merge(changes);
    }
}

function makeVm(snapshot: Partial<ArrivalViewSnapshot> = {}) {
    return Object.assign(
        new TestViewModel({
            stage: "welcome",
            intent: "create",
            browserOpened: false,
            serverName: "matrix.org",
            progress: "signing_in",
            clockOrigin: 0,
            sound: false,
            language: "en",
            languages: [
                { value: "en", label: "English" },
                { value: "pt-BR", label: "Português (Brasil)" },
            ],
            canChangeServer: true,
            ...snapshot,
        }),
        {
            getStarted: vi.fn(),
            signIn: vi.fn(),
            openBrowser: vi.fn(),
            reopenBrowser: vi.fn(),
            goBack: vi.fn(),
            changeServer: vi.fn(),
            setLanguage: vi.fn(),
            leave: vi.fn(),
            finished: vi.fn(),
        } satisfies ArrivalViewActions,
    );
}

describe("ArrivalView", () => {
    beforeEach(() => {
        // The sky has its own tests; here it would only slow things down, so these run as on a computer without
        // WebGL.
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("welcomes people with the promise and the two ways in", async () => {
        const vm = makeVm();
        render(<ArrivalView vm={vm} />);

        expect(screen.getByRole("heading", { level: 1, name: "Talk in another orbit" })).toBeInTheDocument();
        expect(screen.getByText("Your community, far from prying eyes.")).toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: "Get started" }));
        expect(vm.getStarted).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "I already have an account" }));
        expect(vm.signIn).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Use another server" }));
        expect(vm.changeServer).toHaveBeenCalled();
    });

    it("draws a still sky when WebGL is unavailable", () => {
        const { container } = render(<ArrivalView vm={makeVm()} />);
        expect(container.firstElementChild?.className).toContain("noScene");
    });

    it("keeps the keyboard and screen readers off the app underneath until it leaves", () => {
        const vm = makeVm({ stage: "setup" });
        const page = (arrival: boolean): React.JSX.Element => (
            <>
                <button type="button">Behind</button>
                <div inert>Already inert</div>
                {arrival && <ArrivalView vm={vm} />}
            </>
        );
        const { rerender } = render(page(true));
        const behind = screen.getByRole("button", { name: "Behind", hidden: true });
        const alreadyInert = screen.getByText("Already inert");
        expect(behind.closest("[inert]")).not.toBeNull();

        act(() => vm.update({ stage: "leaving" }));
        expect(behind.closest("[inert]")).toBeNull();
        expect(alreadyInert).toHaveAttribute("inert");

        act(() => vm.update({ stage: "setup" }));
        expect(behind.closest("[inert]")).not.toBeNull();
        rerender(page(false));
        expect(behind.closest("[inert]")).toBeNull();
        expect(alreadyInert).toHaveAttribute("inert");
    });

    it("lets people pick their language", async () => {
        const vm = makeVm();
        render(<ArrivalView vm={vm} />);
        await userEvent.selectOptions(screen.getByLabelText("Language"), "pt-BR");
        expect(vm.setLanguage).toHaveBeenCalledWith("pt-BR");
    });

    it("hides the server choice when the app is locked to one server", () => {
        render(<ArrivalView vm={makeVm({ canChangeServer: false })} />);
        expect(screen.queryByRole("button", { name: "Use another server" })).not.toBeInTheDocument();
    });

    it("shows an error on the welcome", () => {
        render(<ArrivalView vm={makeVm({ error: "Something broke" })} />);
        expect(screen.getByRole("alert")).toHaveTextContent("Something broke");
    });

    describe("waiting for the browser", () => {
        beforeEach(() => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
        });

        it("opens the browser once the camera has moved, then waits", async () => {
            const vm = makeVm();
            render(<ArrivalView vm={vm} />);
            act(() => vm.update({ stage: "browser" }));
            expect(vm.openBrowser).not.toHaveBeenCalled();
            await act(async () => {
                await vi.advanceTimersByTimeAsync(2200);
            });
            expect(vm.openBrowser).toHaveBeenCalledTimes(1);

            expect(screen.getByRole("heading", { name: "Finish in your browser" })).toBeInTheDocument();
            expect(screen.getByText(/We opened matrix.org so you can create your account/)).toBeInTheDocument();
            expect(screen.getByText("Opening your browser…")).toBeInTheDocument();
            // Nothing to reopen before the page has opened once.
            expect(screen.getByRole("button", { name: "Open the page again" })).toBeDisabled();

            act(() => vm.update({ browserOpened: true }));
            expect(screen.getByText("Waiting for you in the browser…")).toBeInTheDocument();
            await userEvent.click(screen.getByRole("button", { name: "Open the page again" }));
            expect(vm.reopenBrowser).toHaveBeenCalled();
            await userEvent.click(screen.getByRole("button", { name: "Go back" }));
            expect(vm.goBack).toHaveBeenCalled();
        });

        it("explains how to come back after a while", async () => {
            render(<ArrivalView vm={makeVm({ stage: "browser", browserOpened: true })} />);
            expect(screen.queryByText(/may ask whether to open Aether/)).not.toBeInTheDocument();
            await act(async () => {
                await vi.advanceTimersByTimeAsync(26000);
            });
            expect(screen.getByText(/may ask whether to open Aether/)).toBeInTheDocument();
        });

        it("speaks of signing in to someone who has an account", () => {
            render(<ArrivalView vm={makeVm({ stage: "browser", intent: "signin" })} />);
            expect(screen.getByText(/so you can sign in/)).toBeInTheDocument();
        });
    });

    describe("coming back", () => {
        beforeEach(() => {
            vi.useFakeTimers({ shouldAdvanceTime: true });
        });

        it("follows signing in, welcomes the person by name, then fades into the app", async () => {
            const vm = makeVm({ stage: "returning" });
            render(<ArrivalView vm={vm} />);
            expect(screen.getByText("Signing you in…")).toBeInTheDocument();

            act(() => vm.update({ progress: "syncing" }));
            expect(screen.getByText("Getting your space ready…")).toBeInTheDocument();

            act(() => vm.update({ stage: "arrived", displayName: "Maya" }));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(500);
            });
            expect(screen.getByRole("heading", { name: "You're in." })).toBeInTheDocument();
            expect(screen.getByText("Welcome to Aether, Maya.")).toBeInTheDocument();

            await act(async () => {
                await vi.advanceTimersByTimeAsync(2400);
            });
            expect(vm.leave).toHaveBeenCalled();

            act(() => vm.update({ stage: "leaving" }));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1200);
            });
            expect(vm.finished).toHaveBeenCalled();
        });
    });
});
