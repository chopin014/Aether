/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { ArrivalView, type ArrivalViewActions, type ArrivalViewSnapshot } from "./ArrivalView";
import { useMockedViewModel } from "../../core/viewmodel";

function ArrivalStory(snapshot: ArrivalViewSnapshot): JSX.Element {
    const vm = useMockedViewModel<ArrivalViewSnapshot, ArrivalViewActions>(snapshot, {
        getStarted: fn(),
        signIn: fn(),
        openBrowser: fn(),
        reopenBrowser: fn(),
        goBack: fn(),
        changeServer: fn(),
        setLanguage: fn(),
        leave: fn(),
        finished: fn(),
    });
    // The arrival fills the window; keyed by stage so each story starts its own choreography.
    return <ArrivalView key={snapshot.stage} vm={vm} />;
}

const meta = {
    title: "Desktop/Arrival",
    component: ArrivalStory,
    parameters: { layout: "fullscreen" },
    // The sky is drawn live on the GPU against the clock, so no two screenshots match: no snapshot baselines.
    tags: ["!snapshot"],
    args: {
        stage: "welcome",
        intent: "create",
        browserOpened: false,
        serverName: "matrix.org",
        progress: "signing_in",
        clockOrigin: Date.now(),
        sound: false,
        language: "en",
        languages: [
            { value: "en", label: "English" },
            { value: "pt-BR", label: "Português (Brasil)" },
        ],
        canChangeServer: true,
    },
} satisfies Meta<typeof ArrivalStory>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The opening: the sun rises over the planet and the promise appears. */
export const Welcome: Story = {};

export const WelcomeWithError: Story = {
    args: { error: "Aether couldn't open the matrix.org page. Check your connection and try again." },
};

/** Waiting while the person makes their account in the browser. */
export const Browser: Story = { args: { stage: "browser", browserOpened: true } };

export const BrowserSignIn: Story = { args: { stage: "browser", intent: "signin", browserOpened: true } };

/** Back from the browser, loading. */
export const Returning: Story = { args: { stage: "returning", progress: "syncing" } };

/** Signed in: the orbit closes. */
export const Arrived: Story = { args: { stage: "arrived", displayName: "Maya" } };
