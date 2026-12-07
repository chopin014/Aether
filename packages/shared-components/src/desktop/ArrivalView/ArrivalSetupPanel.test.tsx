/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { ArrivalSetupPanel, type ArrivalSetupViewActions, type ArrivalSetupViewSnapshot } from "./ArrivalSetupPanel";
import { BaseViewModel } from "../../core/viewmodel";

class TestViewModel extends BaseViewModel<ArrivalSetupViewSnapshot, object> {
    public constructor(snapshot: ArrivalSetupViewSnapshot) {
        super({}, snapshot);
    }

    public update(changes: Partial<ArrivalSetupViewSnapshot>): void {
        this.snapshot.merge(changes);
    }
}

const colors = {
    rail: "#000",
    sidebar: "#111",
    chat: "#222",
    raised: "#333",
    text: "#fff",
    mutedText: "#aaa",
    accent: "#8ed8ea",
};

function makeVm(snapshot: Partial<ArrivalSetupViewSnapshot> = {}) {
    return Object.assign(
        new TestViewModel({
            step: "profile",
            userId: "@maya:matrix.org",
            displayName: "maya",
            avatarBusy: false,
            saving: false,
            themes: [
                { id: "aether-dark", kind: "night", colors },
                { id: "aether-light", kind: "day", colors },
                { id: "discord-onyx", kind: "onyx", colors },
            ],
            theme: "aether-dark",
            microphone: {
                access: "granted",
                level: 0.4,
                hearing: true,
                inputs: [{ id: "mic", label: "Desk microphone" }],
                inputId: "mic",
                outputs: [{ id: "out", label: "Headphones" }],
                outputId: "out",
            },
            copied: false,
            search: { state: "idle" },
            inviteInvalid: false,
            ...snapshot,
        }),
        {
            setDisplayName: vi.fn(),
            chooseAvatar: vi.fn(),
            next: vi.fn(),
            skip: vi.fn(),
            selectTheme: vi.fn(),
            allowMicrophone: vi.fn(),
            setInput: vi.fn(),
            setOutput: vi.fn(),
            playTestSound: vi.fn(),
            copyAddress: vi.fn(),
            findPerson: vi.fn(),
            messagePerson: vi.fn(),
            joinServer: vi.fn(),
        } satisfies ArrivalSetupViewActions,
    );
}

describe("ArrivalSetupPanel", () => {
    beforeEach(() => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("shows the profile as others will see it, and tells the sky which step it's on", async () => {
        const vm = makeVm();
        const onStep = vi.fn();
        render(<ArrivalSetupPanel vm={vm} onStep={onStep} />);
        expect(onStep).toHaveBeenCalledWith("profile");
        expect(screen.getByRole("img", { name: "Step 1 of 4" })).toBeInTheDocument();
        expect(screen.getByText("@maya:matrix.org")).toBeInTheDocument();

        await userEvent.type(screen.getByLabelText("Display name"), "!");
        expect(vm.setDisplayName).toHaveBeenCalledWith("maya!");

        const picture = new File(["x"], "me.png", { type: "image/png" });
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        await userEvent.upload(input, picture);
        expect(vm.chooseAvatar).toHaveBeenCalledWith(picture);

        await userEvent.click(screen.getByRole("button", { name: "Continue" }));
        expect(vm.next).toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Skip" }));
        expect(vm.skip).toHaveBeenCalled();

        act(() => vm.update({ step: "look" }));
        expect(onStep).toHaveBeenLastCalledWith("look");
    });

    it("says when the profile didn't save", () => {
        render(<ArrivalSetupPanel vm={makeVm({ profileError: "save_failed" })} />);
        expect(screen.getByRole("alert").textContent).toMatch(/Your profile didn.t save/);
    });

    it("offers looks to pick from", async () => {
        const vm = makeVm({ step: "look" });
        render(<ArrivalSetupPanel vm={vm} />);
        expect(screen.getByRole("radio", { name: "Night" })).toBeChecked();
        await userEvent.click(screen.getByRole("radio", { name: "Day" }));
        expect(vm.selectTheme).toHaveBeenCalledWith("aether-light");
    });

    it("checks the sound with the chosen devices", async () => {
        const vm = makeVm({ step: "sound" });
        render(<ArrivalSetupPanel vm={vm} />);
        expect(screen.getByLabelText("Microphone")).toHaveValue("mic");
        await userEvent.click(screen.getByRole("button", { name: "Play a test sound" }));
        expect(vm.playTestSound).toHaveBeenCalled();
    });

    it("asks for the microphone, and explains when it isn't allowed", async () => {
        const vm = makeVm({ step: "sound" });
        vm.update({ microphone: { ...vm.getSnapshot().microphone, access: "unknown" } });
        render(<ArrivalSetupPanel vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Allow microphone" }));
        expect(vm.allowMicrophone).toHaveBeenCalled();

        act(() => vm.update({ microphone: { ...vm.getSnapshot().microphone, access: "denied" } }));
        expect(screen.getByText(/Aether can't use your microphone/)).toBeInTheDocument();
    });

    it("shares the address, finds people and joins servers", async () => {
        const vm = makeVm({ step: "people" });
        render(<ArrivalSetupPanel vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Copy" }));
        expect(vm.copyAddress).toHaveBeenCalled();

        await userEvent.type(screen.getByRole("textbox", { name: "Message someone" }), "alex{Enter}");
        expect(vm.findPerson).toHaveBeenCalledWith("alex");
        act(() =>
            vm.update({
                search: { state: "found", person: { userId: "@alex:matrix.org", displayName: "Alex" } },
            }),
        );
        await userEvent.click(screen.getByRole("button", { name: "Say hi" }));
        expect(vm.messagePerson).toHaveBeenCalled();

        await userEvent.type(screen.getByRole("textbox", { name: "Join a server" }), "nope");
        await userEvent.click(screen.getByRole("button", { name: "Join" }));
        expect(vm.joinServer).toHaveBeenCalledWith("nope");
        act(() => vm.update({ inviteInvalid: true }));
        expect(screen.getByRole("alert")).toHaveTextContent("That doesn't look like an invite link.");

        // The last step goes into the app.
        await userEvent.click(screen.getByRole("button", { name: "Enter Aether" }));
        expect(vm.next).toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: "Skip" })).not.toBeInTheDocument();
    });
});
