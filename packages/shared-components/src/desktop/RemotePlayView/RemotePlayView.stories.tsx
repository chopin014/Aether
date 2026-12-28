import React, { type JSX, useState } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import {
    RemotePlayControlBanner,
    RemotePlayRequests,
    RemotePlayTileOverlay,
    type RemotePlayDirect,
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
    setPlayerPermission: fn(),
    setClipboardEnabled: fn(),
    takeBackControl: fn(),
    requestToPlay: fn(),
    requestControl: fn(),
    setControlCaptured: fn(),
    controlKey: fn(),
    controlButton: fn(),
    controlMove: fn(),
    controlPoint: fn(),
    controlWheel: fn(),
    setVoiceOverlay: fn(),
    toggleStatsOverlay: fn(),
    setStreamSettings: fn(),
    attachPicture: fn(),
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
    /** Whether the call is fullscreen. */
    fullscreen: boolean;
    /** Whether this tile shows as a game session, the game alone filling the window. */
    session: boolean;
}

/** A screen share tile, sized like one on the call stage. */
function Stage({ local, fullscreen, session, ...snapshot }: Args): JSX.Element {
    const [padType, setPadType] = useState<Args["padType"]>();
    const guest = snapshot.guests[bob.userId];
    const hasDemoCursor = guest?.kind === "playing" && guest.cursor?.status === "visible";
    const vm = useMockedViewModel({ ...snapshot, padType: padType ?? snapshot.padType }, { ...actions, setPadType });
    const stage: RemotePlayStage = {
        fullscreen,
        toggleFullscreen: fn(),
        session,
        openSession: fn(),
        showCall: fn(),
        closeSession: fn(),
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
                width: session ? 960 : 720,
                aspectRatio: "16 / 9",
                borderRadius: session ? 0 : 8,
                overflow: "hidden",
                background: "linear-gradient(135deg, #1b2735, #3a1c4a)",
            }}
        >
            {hasDemoCursor && (
                <video
                    data-remote-play-video="call"
                    ref={(video) => {
                        if (video)
                            Object.defineProperties(video, {
                                videoWidth: { value: 1280, configurable: true },
                                videoHeight: { value: 720, configurable: true },
                            });
                    }}
                    style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}
                />
            )}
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
    args: {
        local: false,
        fullscreen: false,
        session: false,
        host: null,
        requests: [],
        guests: {},
        voiceOverlay: "speaking",
        statsOverlay: false,
        padType: "xbox360",
        shareComputer: "off",
    },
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
    stream: { frameRate: 60, maxHeight: null, maxKbps: null, codec: null },
    codecs: ["H264", "H265", "AV1", "VP8", "VP9"],
});

const offer = (extra: Partial<Extract<RemotePlayGuestState, { kind: "offer" }>>): Args["guests"] => ({
    [bob.userId]: {
        kind: "offer",
        open: true,
        full: false,
        hasController: true,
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

const DIRECT: RemotePlayDirect = {
    fps: 60,
    rttMs: 4,
    kbps: 18_400,
    codec: "H264",
    width: 1920,
    height: 1080,
    decodeMs: 1.2,
    encodeMs: null,
    lossPercent: 0,
    bufferMs: 2.4,
    relayed: false,
    limitedBy: null,
};
const SENDING: RemotePlayDirect = { ...DIRECT, decodeMs: null, bufferMs: null, encodeMs: 3.1 };
export const DualShockControllerOffer: Story = {
    args: { guests: offer({}), padType: "dualshock4" },
};

export const HostStarting: Story = {
    args: { local: true, host: { kind: "off", unavailable: null, starting: true, driver: null } },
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
        host: hostOn([{ ...carol, grantId: "g1", seat: 2, phase: "active", control: false, direct: null }]),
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
        host: hostOn([{ ...carol, grantId: "g1", seat: 2, phase: "active", control: true, direct: null }]),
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
        host: hostOn([{ ...bob, grantId: "g1", seat: 2, phase: "active", control: true, direct: null }]),
    },
};

/** Step 4 for the host: control taken back, with the stop key or the banner. */
/** The host's players, and how the game reaches each: straight, through a relay, or through the call. */
export const HostPlayersConnections: Story = {
    args: {
        local: true,
        host: hostOn([
            { ...bob, grantId: "g1", seat: 2, phase: "active", control: false, direct: SENDING },
            {
                ...carol,
                grantId: "g2",
                seat: 3,
                phase: "active",
                control: false,
                direct: { ...SENDING, relayed: true },
            },
            { ...dave, grantId: "g3", seat: 4, phase: "idle", control: false, direct: null },
        ]),
    },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByTestId("remote-play-host-menu"));
    },
};

/** The host's stream quality, unfolded. */
export const HostStreamSettings: Story = {
    args: {
        local: true,
        host: hostOn([{ ...bob, grantId: "g1", seat: 2, phase: "active", control: false, direct: SENDING }]),
    },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByTestId("remote-play-host-menu"));
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Stream quality" }));
    },
};

export const HostTookBack: Story = {
    args: { local: true, host: hostOn([], "Bob") },
};

/** Only a controller to join with: "Join in" asks at once. */
export const GuestInvited: Story = {
    args: { guests: offer({}) },
};

export const GuestNoController: Story = {
    args: { guests: offer({ hasController: false }) },
};

/** Step 1 for a guest: the sharer can give control, so asking for it sits next to asking to play. */
/** With the keyboard and mouse to ask for too, "Join in" asks how to play. */
export const GuestJoinSheet: Story = {
    args: { guests: offer({ control: true }) },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Join in" }));
    },
};

/** Without a controller, the keyboard and mouse are the way to play. */
export const GuestJoinSheetNoController: Story = {
    args: { guests: offer({ control: true, hasController: false }) },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Join in" }));
    },
};

export const GuestRequesting: Story = {
    args: { guests: { [bob.userId]: { kind: "requesting", hostName: "Bob", control: false } } },
};

/** Step 2 for a guest: waiting for the sharer's answer. */
export const GuestRequestingControl: Story = {
    args: { guests: { [bob.userId]: { kind: "requesting", hostName: "Bob", control: true } } },
};

/** Joining goes fullscreen at once: the sharer's answer is awaited there. */
export const GuestRequestingFullscreen: Story = {
    args: {
        fullscreen: true,
        session: true,
        guests: { [bob.userId]: { kind: "requesting", hostName: "Bob", control: false } },
    },
};

export const GuestPlaying: Story = {
    args: { guests: playing({}) },
};

export const GuestPlayingDirect: Story = {
    args: { guests: playing({ roundTripMs: 9, direct: DIRECT }) },
};

export const GuestPlayingWithDetails: Story = {
    args: { statsOverlay: true, guests: playing({ roundTripMs: 9, direct: DIRECT }) },
};

export const GuestPlayingRelayedWithDetails: Story = {
    args: { statsOverlay: true, guests: playing({ roundTripMs: 31, direct: { ...DIRECT, rttMs: 28, relayed: true } }) },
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
    args: { fullscreen: true, session: true, guests: playing({ control: true }) },
};

/** The applet opened: input, view, call, and stopping. */
export const GuestFullscreenApplet: Story = {
    args: { fullscreen: true, session: true, voiceOverlay: "always", guests: playing({ control: true }) },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Game controls" }));
    },
};

export const GuestFullscreenAppletDirect: Story = {
    args: { fullscreen: true, session: true, voiceOverlay: "off", guests: playing({ roundTripMs: 9, direct: DIRECT }) },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Game controls" }));
    },
};

export const GuestEnded: Story = {
    args: { guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "declined" } } },
};

/** A session that ends while fullscreen says so there, with the way back to the call. */
export const GuestEndedFullscreen: Story = {
    args: {
        fullscreen: true,
        session: true,
        guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "declined" } },
    },
};

export const GuestControlReclaimed: Story = {
    args: { guests: { [bob.userId]: { kind: "ended", hostName: "Bob", reason: "reclaimed" } } },
};

export const HostWithGuestPermissions: Story = {
    args: {
        local: true,
        host: hostOn([
            {
                ...bob,
                grantId: "g1",
                seat: 2,
                phase: "waiting",
                control: true,
                direct: null,
                permissions: { controller: false, keyboard: false, mouse: true, clipboard: true },
                canChangeControl: true,
                canShareClipboard: true,
            },
        ]),
    },
    play: async ({ canvasElement }) => {
        await userEvent.click(within(canvasElement).getByRole("button", { name: "Players 2/4" }));
    },
};

export const WatchingWithClipboard: Story = {
    args: {
        guests: playing({
            permissions: { controller: false, keyboard: false, mouse: false, clipboard: true },
            canShareClipboard: true,
        }),
    },
};

/** Move the pointer over the picture to see the host cursor and its hotspot. */
export const GuestAbsoluteCursor: Story = {
    args: {
        guests: playing({
            control: true,
            captured: true,
            cursor: {
                status: "visible",
                shape: {
                    hash: "a".repeat(64),
                    png: "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAATklEQVR4nK3RQQoAIAhE0bn/pSdaCFEqjvahnT4CAYAYxinC3QSh1UV41kF4pyIPoCIuoCAhUEVSoIJ4w9GLARtqXeFa0K+Q/KjdH6QCLMaR2Sez4kx0AAAAAElFTkSuQmCC",
                    x: 0,
                    y: 0,
                },
            },
        }),
    },
    play: ({ canvasElement }) => {
        within(canvasElement).getByTestId("remote-play-capture").focus();
    },
};

export const GuestWayland: Story = {
    args: { guests: playing({ control: true, cursor: { status: "wayland" } }) },
};
