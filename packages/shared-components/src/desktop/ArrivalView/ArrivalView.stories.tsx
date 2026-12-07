/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { ArrivalView, type ArrivalViewActions, type ArrivalViewSnapshot } from "./ArrivalView";
import {
    type ArrivalUnlockStep,
    type ArrivalUnlockViewActions,
    type ArrivalUnlockViewSnapshot,
} from "./ArrivalUnlockPanel";
import {
    type ArrivalSetupStep,
    type ArrivalSetupViewActions,
    type ArrivalSetupViewSnapshot,
} from "./ArrivalSetupPanel";
import { useMockedViewModel } from "../../core/viewmodel";

type ArrivalStoryProps = ArrivalViewSnapshot & {
    /** The unlock step shown on the `unlock` stage. */
    unlockStep?: ArrivalUnlockStep;
    /** The step shown on the `setup` stage. */
    setupStep?: ArrivalSetupStep;
};

const night = {
    rail: "#090a12",
    sidebar: "#090a12",
    chat: "#12142a",
    raised: "#1c1f38",
    text: "#eceaf6",
    mutedText: "#9a9cc0",
    accent: "#8ed8ea",
};
const day = {
    rail: "#f6f5fb",
    sidebar: "#f6f5fb",
    chat: "#ffffff",
    raised: "#eceaf6",
    text: "#090a12",
    mutedText: "#4c5070",
    accent: "#1f6577",
};
const onyx = {
    rail: "#000000",
    sidebar: "#0c0c0e",
    chat: "#070709",
    raised: "#1a1a1e",
    text: "#f2f2f2",
    mutedText: "#94949c",
    accent: "#5865f2",
};

function ArrivalStory({ unlockStep = "choose", setupStep = "profile", ...snapshot }: ArrivalStoryProps): JSX.Element {
    const unlock = useMockedViewModel<ArrivalUnlockViewSnapshot, ArrivalUnlockViewActions>(
        {
            step: unlockStep,
            canUseDevice: true,
            canUseKey: true,
            canSkip: true,
            checkingKey: false,
            emoji: ["🐶", "🔑", "🚀", "🌵", "🎸", "☂️", "🦋"],
        },
        {
            useDevice: fn(),
            useKey: fn(),
            submitKey: fn(),
            confirmEmoji: fn(),
            rejectEmoji: fn(),
            back: fn(),
            cantConfirm: fn(),
            skip: fn(),
            confirmSkip: fn(),
            finish: fn(),
        },
    );
    const setup = useMockedViewModel<ArrivalSetupViewSnapshot, ArrivalSetupViewActions>(
        {
            step: setupStep,
            userId: "@maya:matrix.org",
            displayName: "Maya",
            avatarBusy: false,
            saving: false,
            themes: [
                { id: "aether-dark", kind: "night", colors: night },
                { id: "aether-light", kind: "day", colors: day },
                { id: "discord-onyx", kind: "onyx", colors: onyx },
            ],
            theme: "aether-dark",
            microphone: {
                access: "granted",
                level: 0.5,
                hearing: true,
                inputs: [{ id: "mic", label: "Desk microphone" }],
                inputId: "mic",
                outputs: [{ id: "out", label: "Headphones" }],
                outputId: "out",
            },
            copied: false,
            search: { state: "idle" },
            inviteInvalid: false,
        },
        {
            setDisplayName: fn(),
            chooseAvatar: fn(),
            next: fn(),
            skip: fn(),
            selectTheme: fn(),
            allowMicrophone: fn(),
            setInput: fn(),
            setOutput: fn(),
            playTestSound: fn(),
            copyAddress: fn(),
            findPerson: fn(),
            messagePerson: fn(),
            joinServer: fn(),
        },
    );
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
    return <ArrivalView key={snapshot.stage} vm={vm} unlock={unlock} setup={setup} />;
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

/** Signed in on a new device: confirm it's you to unlock your messages. */
export const Unlock: Story = { args: { stage: "unlock", intent: "signin" } };

export const UnlockWithRecoveryKey: Story = { args: { stage: "unlock", intent: "signin", unlockStep: "key" } };

export const UnlockComparingEmoji: Story = { args: { stage: "unlock", intent: "signin", unlockStep: "compare" } };

/** A new account: make Aether yours, starting with the profile. */
export const MakeItYours: Story = { args: { stage: "setup" } };

export const MakeItYoursLook: Story = { args: { stage: "setup", setupStep: "look" } };

export const MakeItYoursSound: Story = { args: { stage: "setup", setupStep: "sound" } };

export const MakeItYoursPeople: Story = { args: { stage: "setup", setupStep: "people" } };
