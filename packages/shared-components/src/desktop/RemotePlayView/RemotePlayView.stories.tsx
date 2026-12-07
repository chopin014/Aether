import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import {
    RemotePlayControlBanner,
    RemotePlayRequests,
    RemotePlayTileOverlay,
    type RemotePlayGuestState,
    type RemotePlayStage,
    type RemotePlayViewSnapshot,
} from "./RemotePlayView";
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
    takeBackControl: fn(),
    requestToPlay: fn(),
    requestControl: fn(),
    setControlCaptured: fn(),
    controlKey: fn(),
    controlButton: fn(),
    controlMove: fn(),
    controlWheel: fn(),
    setVoiceOverlay: fn(),
    attachPicture: fn(),
    showShares: fn(() => () => {}),
    watchStageWindow: fn(() => () => {}),
    cancelRequest: fn(),
    leaveGame: fn(),
    dismiss: fn(),
};

const bob = { userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" };
const carol = { userId: "@carol:example.org", displayName: "Carol", initialLetter: "C" };
const dave = { userId: "@dave:example.org", displayName: "Dave", initialLetter: "D" };

const members: RemotePlayStage["members"] = [
    { ...bob, id: "bob", speaking: true, muted: false, deafened: false },
    { ...carol, id: "carol", speaking: false, muted: true, deafened: false },
    { ...dave, id: "dave", speaking: false, muted: false, deafened: true },
    {
        userId: "@me:example.org",
        displayName: "You",
        initialLetter: "Y",
        id: "me",
        speaking: false,
        muted: false,
        deafened: false,
    },
];

interface Args extends RemotePlayViewSnapshot {
    local: boolean;
    /** Whether the stage is fullscreen with this tile in focus. */
    fullscreen: boolean;
}

/** A screen share tile, sized like one on the call stage. */
function Stage({ local, fullscreen, ...snapshot }: Args): JSX.Element {
    const vm = useMockedViewModel(snapshot, actions);
    const stage: RemotePlayStage = {
        fullscreen,
        toggleFullscreen: fn(),
        volumePercent: 80,
        setVolume: fn(),
        micMuted: false,
        toggleMic: fn(),
        deafened: false,
        toggleDeafened: fn(),
        members,
    };
    return (
        <div
            style={{
                position: "relative",
                width: fullscreen ? 960 : 720,
                aspectRatio: "16 / 9",
                borderRadius: fullscreen ? 0 : 8,
                overflow: "hidden",
                background: "linear-gradient(135deg, #1b2735, #3a1c4a)",
            }}
        >
            <RemotePlayTileOverlay
                vm={vm}
                share={local ? "@alice:example.org:ALICE" : bob.userId}
                displayName="Bob"
                local={local}
                stage={local ? undefined : stage}
            />
            <RemotePlayRequests vm={vm} />
            <RemotePlayControlBanner vm={vm} />
        </div>
    );
}

const meta = {
    title: "Desktop/RemotePlay",
    component: Stage,
    tags: ["autodocs"],
    args: { local: false, fullscreen: false, host: null, requests: [], guests: {}, voiceOverlay: "speaking" },
} satisfies Meta<typeof Stage>;

export default meta;
type Story = StoryObj<typeof meta>;

const hostOn = (players: Extract<Args["host"], { kind: "on" }>["players"], tookBackFrom: string | null = null) => ({
    kind: "on" as const,
    open: true,
    paused: false,
    seats: 4,
    players,
    tookBackFrom,
});

const offer = (extra: Partial<Extract<RemotePlayGuestState, { kind: "offer" }>>): Args["guests"] => ({
    [bob.userId]: {
        kind: "offer",
        open: true,
        full: false,
        hasController: true,
        pressToJoin: false,
        busy: false,
        control: false,
        ...extra,
    },
});

const playing = (extra: Partial<Extract<RemotePlayGuestState, { kind: "playing" }>>): Args["guests"] => ({
    [bob.userId]: {
        kind: "playing",
        hostName: "Bob",
        seat: 2,
        status: "applying",
        roundTripMs: 21,
        controllerConnected: true,
        stalled: false,
        reconnecting: false,
        control: false,
        captured: false,
        direct: null,
        ...extra,
    },
});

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
        host: hostOn([{ ...carol, grantId: "g1", seat: 2, phase: "active", control: false }]),
        requests: [
            { ...bob, id: "r1", trust: "signed", control: false, controlBlocked: null, confirming: false },
            { ...dave, id: "r2", trust: "unverified", control: false, controlBlocked: null, confirming: false },
        ],
    },
};

/** Step 1 for the host: someone asks for control. Allowing it is the red button, next to a controller-only answer. */
export const HostControlRequest: Story = {
    args: {
        local: true,
        host: hostOn([]),
        requests: [{ ...bob, id: "r1", trust: "verified", control: true, controlBlocked: null, confirming: false }],
    },
};

/** A device nobody verified may ask for control, but only gets a controller. */
export const HostControlRequestUnverified: Story = {
    args: {
        local: true,
        host: hostOn([]),
        requests: [
            { ...dave, id: "r1", trust: "unverified", control: true, controlBlocked: "unverified", confirming: false },
        ],
    },
};

/** One person at a time: a second request for control can only play with a controller. */
export const HostControlRequestTaken: Story = {
    args: {
        local: true,
        host: hostOn([{ ...carol, grantId: "g1", seat: 2, phase: "active", control: true }]),
        requests: [{ ...bob, id: "r1", trust: "signed", control: true, controlBlocked: "taken", confirming: false }],
    },
};

/** Step 2 for the host: the desktop app's own dialog asks again; the card waits for it. */
export const HostControlConfirming: Story = {
    args: {
        local: true,
        host: hostOn([]),
        requests: [{ ...bob, id: "r1", trust: "verified", control: true, controlBlocked: null, confirming: true }],
    },
};

/** Step 3 for the host: while someone has control, the banner says who and how to take it back. */
export const HostControlled: Story = {
    args: {
        local: true,
        host: hostOn([{ ...bob, grantId: "g1", seat: 2, phase: "active", control: true }]),
    },
};

/** Step 4 for the host: control taken back, with the stop key or the banner. */
export const HostTookBack: Story = {
    args: { local: true, host: hostOn([], "Bob") },
};

export const GuestInvited: Story = {
    args: { guests: offer({ pressToJoin: true }) },
};

export const GuestNoController: Story = {
    args: { guests: offer({ hasController: false }) },
};

/** Step 1 for a guest: the sharer can give control, so asking for it sits next to asking to play. */
export const GuestControlOffer: Story = {
    args: { guests: offer({ control: true }) },
};

/** Without a controller, control is the way to play, so it leads. */
export const GuestControlOfferNoController: Story = {
    args: { guests: offer({ control: true, hasController: false }) },
};

export const GuestRequesting: Story = {
    args: { guests: { [bob.userId]: { kind: "requesting", hostName: "Bob", control: false } } },
};

/** Step 2 for a guest: waiting for the sharer's answer. */
export const GuestRequestingControl: Story = {
    args: { guests: { [bob.userId]: { kind: "requesting", hostName: "Bob", control: true } } },
};

export const GuestPlaying: Story = {
    args: { guests: playing({}) },
};

const DIRECT = { fps: 60, rttMs: 4, decodeMs: 1.2, kbps: 18_400, codec: "H264" };

export const GuestPlayingDirect: Story = {
    args: { guests: playing({ roundTripMs: 9, direct: DIRECT }) },
};

export const GuestWaitingForRest: Story = {
    args: { guests: playing({ status: "waiting", roundTripMs: 24 }) },
};

export const GuestReconnecting: Story = {
    args: { guests: playing({ stalled: true, reconnecting: true }) },
};

/** Step 3 for a guest: control given; a click on the game takes the keyboard and mouse. */
export const GuestControlReady: Story = {
    args: { guests: playing({ control: true, controllerConnected: false }) },
};

/** Step 4 for a guest: playing fullscreen, with the voice overlay and the applet out of the way. */
export const GuestFullscreen: Story = {
    args: { fullscreen: true, guests: playing({ control: true }) },
};

/** The applet opened: input, view, call, and stopping. */
export const GuestFullscreenApplet: Story = {
    args: { fullscreen: true, voiceOverlay: "always", guests: playing({ control: true }) },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Game controls" }));
    },
};

export const GuestFullscreenAppletDirect: Story = {
    args: { fullscreen: true, voiceOverlay: "off", guests: playing({ roundTripMs: 9, direct: DIRECT }) },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Game controls" }));
    },
};

export const GuestEnded: Story = {
    args: { guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "declined" } } },
};

export const GuestControlReclaimed: Story = {
    args: { guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "reclaimed" } } },
};
