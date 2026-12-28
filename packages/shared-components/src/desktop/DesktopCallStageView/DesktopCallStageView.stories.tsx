import React, { type JSX } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { useMockedViewModel } from "../../core/viewmodel";
import type { RemotePlayViewActions, RemotePlayViewSnapshot } from "../RemotePlayView";
import {
    DesktopCallStageView,
    type DesktopCallStageViewSnapshot,
    type DesktopCallStageViewActions,
} from "./DesktopCallStageView";

const actions: DesktopCallStageViewActions = {
    joinCall: fn(),
    returnToLobby: fn(),
    requestDevicePermissions: fn(),
    toggleRaisedHand: fn(),
    sendReaction: fn(),
    dismissDeviceError: fn(),
    leaveCall: fn(),
    reconnect: fn(),
    toggleLocalAudio: fn(),
    toggleLocalVideo: fn(),
    toggleScreenShare: fn(),
    startScreenShareWithQuality: fn(),
    setLetOthersPlay: fn(),
    updateScreenShareQuality: fn(),
    dismissScreenShareError: fn(),
    selectAudioInput: fn(),
    selectAudioOutput: fn(),
    selectVideoInput: fn(),
    setActiveMenu: fn(),
    setOpenTileMenuId: fn(),
    setSpotlightTileId: fn(),
    setLayoutMode: fn(),
    setScreenShareAudioVolume: fn(),
    toggleScreenShareAudioMuted: fn(),
    watchStream: fn(),
    stopWatchingStream: fn(),
    watchStreamOf: fn(),
    openInviteDialog: fn(),
    ringAgain: fn(),
    showRoomChat: fn(),
    toggleFullscreen: fn(),
    renderAudioElement: () => null,
};

/** Storybook fixtures use the same presentation contract as the retained call engine. */
function StageStory(snapshot: DesktopCallStageViewSnapshot): JSX.Element {
    const vm = useMockedViewModel(snapshot, actions);
    return (
        <div style={{ height: "100vh" }}>
            <DesktopCallStageView vm={vm} />
        </div>
    );
}

const remotePlayActions: RemotePlayViewActions = {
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
    setPadType: fn(),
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
    watchStageWindow: () => () => {},
    cancelRequest: fn(),
    leaveGame: fn(),
    dismiss: fn(),
};

/** A stage whose call has remote play, as this device sees it. */
function ComputerStory({
    remotePlayState,
    ...snapshot
}: DesktopCallStageViewSnapshot & { remotePlayState: RemotePlayViewSnapshot }): JSX.Element {
    const remotePlayVm = useMockedViewModel(remotePlayState, remotePlayActions);
    return (
        <StageStory
            {...snapshot}
            remotePlay={remotePlayVm}
            shareComputer={remotePlayState.shareComputer}
            letOthersPlay={remotePlayState.letOthersPlay}
        />
    );
}

const snapshot: DesktopCallStageViewSnapshot = {
    presentation: "channel",
    phase: "in_call",
    roomName: "General Voice",
    participantCount: 2,
    connected: true,
    reconnecting: false,
    encrypted: true,
    keyRotationSuppressed: false,
    localAudioEnabled: true,
    localVideoEnabled: false,
    localDeafened: false,
    sharingScreen: false,
    canShareScreen: true,
    miniMode: false,
    isFullscreen: false,
    layoutMode: "grid",
    spotlightTileId: null,
    activeMenu: null,
    openTileMenuId: null,
    audioInputDevices: [{ id: "mic-1", label: "Studio Mic", selected: true }],
    audioOutputDevices: [{ id: "spk-1", label: "Studio Monitors", selected: true }],
    videoInputDevices: [{ id: "cam-1", label: "HD Webcam", selected: true }],
    participants: [],
    screenShares: [],
    lobbyPreviewVideo: null,
    screenShareQuality: {
        resolutionHeight: 1080,
        frameRate: 30,
        maxBitrate: null,
        includeSystemAudio: true,
    },
    screenSharePolicyLimits: {
        maxResolutionHeight: null,
        maxFrameRate: null,
        maxBitrate: null,
    },
    fatalError: null,
    screenShareError: null,
    deviceError: null,
    needsDevicePermissions: false,
    permissionError: null,
    supportsReactions: true,
    localHandRaised: false,
    ringing: null,
    callees: [],
    lobbyParticipants: [],
    participantMenu: null,
    canShareSystemAudio: true,
};
const participants: DesktopCallStageViewSnapshot["participants"] = [
    {
        id: "alice",
        userId: "@alice:example.org",
        displayName: "Alice",
        initialLetter: "A",
        local: true,
        speaking: false,
        audioEnabled: true,
        videoEnabled: false,
        deafened: false,
        mirror: false,
        waitingForMedia: false,
        unencryptedWarning: false,
        encryptionStatus: "okay",
        handRaisedAt: null,
        reactionEmoji: null,
        video: null,
        locallyMuted: false,
    },
    {
        id: "bob",
        userId: "@bob:example.org",
        displayName: "Bob",
        initialLetter: "B",
        local: false,
        speaking: true,
        audioEnabled: true,
        videoEnabled: false,
        deafened: false,
        mirror: false,
        waitingForMedia: false,
        unencryptedWarning: false,
        encryptionStatus: "okay",
        handRaisedAt: null,
        reactionEmoji: null,
        video: null,
        locallyMuted: false,
    },
];

const meta = {
    title: "Desktop/Call stage",
    component: StageStory,
    args: {
        ...snapshot,
        participants: [
            {
                ...participants[0],
                displayName: "chopin",
                initialLetter: "C",
                appearance: {
                    theme: { primary: "#19163b", accent: "#6327a0" },
                    decoration: "neon-ring",
                    effect: "embers",
                    nameStyle: { font: "pixel", effect: "none", colour: "#c09aff" },
                },
            },
            {
                ...participants[1],
                displayName: "Cherry",
                initialLetter: "C",
                appearance: {
                    theme: { primary: "#b87852", accent: "#dfa875" },
                    decoration: "flame-crown",
                },
            },
        ],
    },
    parameters: { layout: "fullscreen" },
} satisfies Meta<typeof StageStory>;
// Storybook indexes the metadata through its required default export.
export default meta;
type Story = StoryObj<typeof meta>;

export const Connected: Story = {};
/** Odd and even populations exercise sizing and centered incomplete rows. */
const population = (count: number): Story => ({
    args: {
        participantCount: count,
        participants: Array.from({ length: count }, (_, i) => ({
            ...participants[i % participants.length],
            id: `person-${i}`,
            userId: `@person-${i}:example.org`,
            displayName: ["chopin", "LiTz", "Damian", "Alice", "Bob", "Cherry", "Sam", "River", "Alex"][i],
            initialLetter: String(i + 1),
            local: i === 0,
            speaking: i === 2,
        })),
    },
});
export const ThreeParticipants: Story = population(3);
export const FourParticipants: Story = population(4);
export const FiveParticipants: Story = population(5);
export const SixParticipants: Story = population(6);
export const SevenParticipants: Story = population(7);
export const EightParticipants: Story = population(8);
export const NineParticipants: Story = population(9);

export const Conversation: Story = { args: { presentation: "conversation" } };
/** Ringing Bob: his avatar waits faded and pulsing beside ours until he joins. */
export const ConversationRinging: Story = {
    args: {
        presentation: "conversation",
        participants: participants.slice(0, 1),
        participantCount: 1,
        ringing: "ringing",
        callees: [{ userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" }],
    },
};
/** Bob declined: the call says so, and his avatar waits still with a button to ring him again. */
export const ConversationDeclined: Story = {
    args: {
        presentation: "conversation",
        participants: participants.slice(0, 1),
        participantCount: 1,
        ringing: "decline",
        callees: [{ userId: "@bob:example.org", displayName: "Bob", initialLetter: "B", ringing: false }],
    },
};
/** Alice is muted. Bob is deafened too, which his one badge shows instead. */
export const ConversationMuted: Story = {
    args: {
        presentation: "conversation",
        participants: [
            { ...participants[0], audioEnabled: false },
            { ...participants[1], audioEnabled: false, deafened: true },
        ],
    },
};
export const AloneInChannel: Story = { args: { participants: participants.slice(0, 1), participantCount: 1 } };
export const Lobby: Story = {
    args: { phase: "lobby", connected: false, participants: [], needsDevicePermissions: true },
};
/** The lobby previews who is already talking, as Discord's voice channels do. */
export const LobbyWithPeople: Story = {
    args: {
        phase: "lobby",
        connected: false,
        participants: [],
        participantCount: 5,
        lobbyParticipants: ["Insect", "Jay", "nicha", "WW", "LiTz"].map((name) => ({
            userId: `@${name.toLowerCase()}:example.org`,
            displayName: name,
            initialLetter: name[0].toUpperCase(),
        })),
    },
};
/** Bob is muted for this user only, which his tile marks. */
export const MutedByYou: Story = {
    args: { participants: [participants[0], { ...participants[1], speaking: false, locallyMuted: true }] },
};
export const Reconnecting: Story = { args: { phase: "reconnecting", connected: false, reconnecting: true } };
export const Error: Story = {
    args: {
        phase: "error",
        connected: false,
        fatalError: {
            code: "connection",
            title: "Connection interrupted",
            message: "The call server cannot be reached.",
            canReconnect: true,
        },
    },
};
/** Bob's screen in focus; his tile in the strip below is marked LIVE and brings his screen back into focus. */
export const Sharing: Story = {
    args: {
        layoutMode: "spotlight",
        spotlightTileId: "share",
        participants: [meta.args.participants[0], { ...meta.args.participants[1], screenShareTileId: "share" }],
        screenShares: [
            {
                id: "share",
                userId: "@bob:example.org",
                displayName: "Bob",
                initialLetter: "B",
                local: false,
                videoEnabled: true,
                audioEnabled: true,
                unencryptedWarning: false,
                encryptionStatus: "okay",
                video: null,
                hasStreamAudioVolumeControl: true,
                streamAudioVolumePercent: 65,
                streamAudioMuted: false,
            },
        ],
    },
};

/** Someone else went live: their stream is offered, not shown, until the user chooses to watch it. */
export const StreamOffered: Story = {
    args: {
        screenShares: [{ ...Sharing.args!.screenShares![0], watching: false }],
    },
};

/** Watching someone's stream, focused, with its controls shown as when the pointer is on it. */
export const WatchingStream: Story = {
    args: { ...Sharing.args, screenShares: [{ ...Sharing.args!.screenShares![0], watching: true }] },
};

/** The lobby of a call where someone is live: the user can join to watch them. */
export const LobbyWithLiveStream: Story = {
    args: {
        phase: "lobby",
        connected: false,
        participants: [],
        lobbyParticipants: [
            { userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" },
            { userId: "@carol:example.org", displayName: "Carol", initialLetter: "C" },
        ],
        liveStreamers: [{ userId: "@bob:example.org", displayName: "Bob", initialLetter: "B" }],
    },
};

const remotePlayIdle: RemotePlayViewSnapshot = {
    shareComputer: "off",
    letOthersPlay: true,
    host: null,
    requests: [],
    guests: {},
    voiceOverlay: "speaking",
    statsOverlay: false,
    padType: "xbox360",
};

/** One share button: its options say whether the share carries sound and whether others can play. */
export const ShareOptionsMenu: Story = {
    render: (args) => <ComputerStory {...args} activeMenu="screenshare" remotePlayState={remotePlayIdle} />,
};

/** This device shares only its screen: nobody can join in. */
export const SharingScreenOnly: Story = {
    render: (args) => (
        <ComputerStory
            {...args}
            sharingScreen
            layoutMode="spotlight"
            spotlightTileId="own"
            screenShares={[{ ...Sharing.args!.screenShares![0], id: "own", userId: "@me:example.org", local: true }]}
            remotePlayState={{
                ...remotePlayIdle,
                letOthersPlay: false,
                host: { kind: "off", unavailable: null, starting: false, driver: null },
            }}
        />
    ),
};

/** This device shares its computer: the call control is on and the share is named as the computer. */
export const SharingComputer: Story = {
    render: (args) => (
        <ComputerStory
            {...args}
            sharingScreen
            layoutMode="spotlight"
            spotlightTileId="own"
            screenShares={[{ ...Sharing.args!.screenShares![0], id: "own", userId: "@me:example.org", local: true }]}
            remotePlayState={{
                ...remotePlayIdle,
                shareComputer: "on",
                host: {
                    kind: "on",
                    open: true,
                    paused: false,
                    seats: 4,
                    players: [],
                    tookBackFrom: null,
                    stream: { frameRate: 60, maxHeight: null, maxKbps: null, codec: null },
                    codecs: ["H264"],
                },
            }}
        />
    ),
};

/** Someone else shares their computer: their share says so and invites this device to join in. */
export const JoinComputer: Story = {
    render: (args) => (
        <ComputerStory
            {...args}
            {...Sharing.args}
            remotePlayState={{
                ...remotePlayIdle,
                guests: {
                    "@bob:example.org": {
                        kind: "offer",
                        open: true,
                        full: false,
                        hasController: false,
                        busy: false,
                        control: true,
                    },
                },
            }}
        />
    ),
};
