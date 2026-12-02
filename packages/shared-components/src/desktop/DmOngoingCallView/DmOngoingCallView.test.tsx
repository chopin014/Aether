/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@test-utils";
import userEvent from "@testing-library/user-event";

import { DmOngoingCallView, type DmOngoingCallViewPerson, type DmOngoingCallViewSnapshot } from "./DmOngoingCallView";
import { MockViewModel } from "../../core/viewmodel";

function show(people: DmOngoingCallViewPerson[]) {
    const vm = Object.assign(new MockViewModel<DmOngoingCallViewSnapshot>({ people }), {
        joinVoice: vi.fn(),
        joinVideo: vi.fn(),
    });
    const { container } = render(<DmOngoingCallView vm={vm} />);
    return { vm, container };
}

describe("DmOngoingCallView", () => {
    it("shows nothing while nobody is in the call", () => {
        expect(show([]).container).toBeEmptyDOMElement();
    });

    it("shows who is in the call and joins it with or without the camera", async () => {
        const { vm } = show([
            { userId: "@pon:example.org", displayName: "Pon", initialLetter: "P", avatarUrl: "https://e.org/p.png" },
        ]);
        const area = screen.getByRole("region", { name: "Call in progress" });
        expect(within(area).getByText("Pon")).toBeInTheDocument();
        expect(area.querySelector("img")).toHaveAttribute("src", "https://e.org/p.png");

        await userEvent.click(within(area).getByRole("button", { name: "Join call" }));
        expect(vm.joinVoice).toHaveBeenCalledOnce();
        await userEvent.click(within(area).getByRole("button", { name: "Join call with video" }));
        expect(vm.joinVideo).toHaveBeenCalledOnce();
    });
});
