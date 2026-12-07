/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { RecoveryKitView, type RecoveryKitViewActions, type RecoveryKitViewSnapshot } from "./RecoveryKitView";
import { useMockedViewModel } from "../../core/viewmodel";

function RecoveryKitStory(snapshot: RecoveryKitViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<RecoveryKitViewSnapshot, RecoveryKitViewActions>(snapshot, {
        makeKey: fn(),
        copy: fn(),
        saveFile: fn(),
        confirm: fn(),
        remindLater: fn(),
        retry: fn(),
        close: fn(),
    });
    // Shown over the app as a dialog: the app sinks into the dark behind it.
    return (
        <div
            style={{
                minHeight: "100vh",
                display: "grid",
                placeItems: "center",
                background: "radial-gradient(80% 60% at 50% 40%, #171827, #05060c)",
            }}
        >
            <RecoveryKitView key={snapshot.step} vm={vm} />
        </div>
    );
}

const meta = {
    title: "Desktop/RecoveryKit",
    component: RecoveryKitStory,
    parameters: { layout: "fullscreen" },
    // The key settles into place character by character from random ones, so no two screenshots match.
    tags: ["!snapshot"],
    args: {
        step: "intro",
        userId: "@maya:matrix.org",
        dateLabel: "4 Dec 2026",
        copied: false,
        savedFile: false,
    },
} satisfies Meta<typeof RecoveryKitStory>;

export default meta;
type Story = StoryObj<typeof meta>;

const KEY = "EsTc 7nQ2 PGiF wKEA h9Lm 3RxV bZ4u YqJd 8sWe Nf6k Tc2H pM5r";

/** The offer, after the person's first conversation. */
export const Intro: Story = {};

export const Creating: Story = { args: { step: "creating" } };

/** The key, as a keepsake card to copy or save. */
export const Kit: Story = { args: { step: "kit", recoveryKey: KEY } };

export const KitCopied: Story = { args: { step: "kit", recoveryKey: KEY, copied: true, savedFile: true } };

/** Turning recovery on with the saved key. */
export const Confirming: Story = { args: { step: "confirming", recoveryKey: KEY } };

export const Done: Story = { args: { step: "done", recoveryKey: KEY } };

export const Failed: Story = { args: { step: "error" } };
