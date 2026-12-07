/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { RemotePlayRequests, RemotePlayTileOverlay, type RemotePlayViewSnapshot } from "./RemotePlayView";
import { useMockedViewModel } from "../../core/viewmodel";

const actions = {
    startHosting: fn(),
    installDriver: fn(),
    stopHosting: fn(),
    setOpen: fn(),
    setPaused: fn(),
    allow: fn(),
    decline: fn(),
    removePlayer: fn(),
    requestToPlay: fn(),
    showShares: fn(() => () => {}),
    watchStageWindow: fn(() => () => {}),
    cancelRequest: fn(),
    leaveGame: fn(),
    dismiss: fn(),
};

const bob = { userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" };
const carol = { userId: "@carol:example.org", displayName: "Carol", initialLetter: "C" };

interface Args extends RemotePlayViewSnapshot {
    local: boolean;
}

/** A screen share tile, sized like one on the call stage. */
function Stage({ local, ...snapshot }: Args): JSX.Element {
    const vm = useMockedViewModel(snapshot, actions);
    return (
        <div
            style={{
                position: "relative",
                width: 720,
                aspectRatio: "16 / 9",
                borderRadius: 8,
                overflow: "hidden",
                background: "linear-gradient(135deg, #1b2735, #3a1c4a)",
            }}
        >
            <RemotePlayTileOverlay
                vm={vm}
                share={local ? "@alice:example.org:ALICE" : bob.userId}
                displayName="Bob"
                local={local}
            />
            <RemotePlayRequests vm={vm} />
        </div>
    );
}

const meta = {
    title: "Desktop/RemotePlay",
    component: Stage,
    tags: ["autodocs"],
    args: { local: false, host: null, requests: [], guests: {} },
} satisfies Meta<typeof Stage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const HostOff: Story = {
    args: { local: true, host: { kind: "off", unavailable: null, starting: false, driver: null } },
};

export const HostUnavailable: Story = {
    args: { local: true, host: { kind: "off", unavailable: "missing_driver", starting: false, driver: null } },
};

export const HostDriverSetup: Story = {
    args: { local: true, host: { kind: "off", unavailable: "missing_driver", starting: false, driver: "ready" } },
};

export const HostDriverInstalling: Story = {
    args: { local: true, host: { kind: "off", unavailable: "missing_driver", starting: false, driver: "installing" } },
};

export const HostWithRequests: Story = {
    args: {
        local: true,
        host: {
            kind: "on",
            open: true,
            paused: false,
            seats: 4,
            players: [{ ...carol, grantId: "g1", seat: 2, phase: "active" }],
        },
        requests: [
            { ...bob, id: "r1", trust: "signed" },
            { userId: "@dave:example.org", displayName: "Dave", initialLetter: "D", id: "r2", trust: "unverified" },
        ],
    },
};

export const GuestInvited: Story = {
    args: {
        guests: {
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: true,
                pressToJoin: true,
                busy: false,
            },
        },
    },
};

export const GuestNoController: Story = {
    args: {
        guests: {
            [bob.userId]: {
                kind: "offer",
                open: true,
                full: false,
                hasController: false,
                pressToJoin: false,
                busy: false,
            },
        },
    },
};

export const GuestRequesting: Story = {
    args: { guests: { [bob.userId]: { kind: "requesting", hostName: "Bob" } } },
};

export const GuestPlaying: Story = {
    args: {
        guests: {
            [bob.userId]: {
                kind: "playing",
                hostName: "Bob",
                seat: 2,
                status: "applying",
                roundTripMs: 21,
                controllerConnected: true,
                stalled: false,
                reconnecting: false,
            },
        },
    },
};

export const GuestWaitingForRest: Story = {
    args: {
        guests: {
            [bob.userId]: {
                kind: "playing",
                hostName: "Bob",
                seat: 2,
                status: "waiting",
                roundTripMs: 24,
                controllerConnected: true,
                stalled: false,
                reconnecting: false,
            },
        },
    },
};

export const GuestReconnecting: Story = {
    args: {
        guests: {
            [bob.userId]: {
                kind: "playing",
                hostName: "Bob",
                seat: 2,
                status: "applying",
                roundTripMs: 21,
                controllerConnected: true,
                stalled: true,
                reconnecting: true,
            },
        },
    },
};

export const GuestEnded: Story = {
    args: { guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "declined" } } },
};
