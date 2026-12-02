/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { DmOngoingCallView, type DmOngoingCallViewActions, type DmOngoingCallViewSnapshot } from "./DmOngoingCallView";
import { useMockedViewModel } from "../../core/viewmodel";

// The metadata below has a named default re-export, which this rule does not recognize.
/* oxlint-disable storybook/default-exports */
function Area(snapshot: DmOngoingCallViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<DmOngoingCallViewSnapshot, DmOngoingCallViewActions>(snapshot, {
        joinVoice: fn(),
        joinVideo: fn(),
    });
    return <DmOngoingCallView vm={vm} />;
}

const meta = {
    title: "Desktop/DmOngoingCall",
    component: Area,
    args: { people: [{ userId: "@pon:example.org", displayName: "Pon", initialLetter: "P" }] },
} satisfies Meta<typeof Area>;
export { meta as default };
type Story = StoryObj<typeof meta>;
/** Pon called and the user did not answer: Pon waits in the call. */
export const CallerWaiting: Story = {};
export const SeveralPeople: Story = {
    args: {
        people: [
            { userId: "@pon:example.org", displayName: "Pon", initialLetter: "P" },
            { userId: "@ana:example.org", displayName: "Ana", initialLetter: "A" },
        ],
    },
};
