/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { MockViewModel } from "../../core/viewmodel";
import {
    MicrophoneInputWarningView,
    type MicrophoneInputWarningViewActions,
    type MicrophoneInputWarningViewSnapshot,
} from "./MicrophoneInputWarningView";

function makeViewModel(
    problem: MicrophoneInputWarningViewSnapshot["problem"],
): MockViewModel<MicrophoneInputWarningViewSnapshot> & MicrophoneInputWarningViewActions {
    return Object.assign(new MockViewModel<MicrophoneInputWarningViewSnapshot>({ problem }), {
        openVoiceSettings: vi.fn(),
        dismiss: vi.fn(),
    });
}

describe("MicrophoneInputWarningView", () => {
    it("shows nothing while the microphone works", () => {
        const { container } = render(<MicrophoneInputWarningView vm={makeViewModel(null)} />);
        expect(container).toBeEmptyDOMElement();
    });

    it("warns that the microphone delivers no sound", () => {
        render(<MicrophoneInputWarningView vm={makeViewModel("no_input")} />);
        expect(screen.getByRole("alert")).toContainElement(
            screen.getByText("Aether isn’t detecting any input from your microphone. Nobody can hear you."),
        );
    });

    it("warns that the system or the device has muted the microphone", () => {
        render(<MicrophoneInputWarningView vm={makeViewModel("muted")} />);
        expect(screen.getByRole("alert")).toContainElement(
            screen.getByText(
                "Your microphone is muted by your system or a switch on your device. Nobody can hear you.",
            ),
        );
    });

    it("opens the voice settings and dismisses the warning", async () => {
        const vm = makeViewModel("no_input");
        render(<MicrophoneInputWarningView vm={vm} />);
        await userEvent.click(screen.getByRole("button", { name: "Voice settings" }));
        expect(vm.openVoiceSettings).toHaveBeenCalledOnce();
        await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
        expect(vm.dismiss).toHaveBeenCalledOnce();
    });

    it("matches the snapshot", () => {
        const { container } = render(<MicrophoneInputWarningView vm={makeViewModel("muted")} />);
        expect(container).toMatchSnapshot();
    });
});
