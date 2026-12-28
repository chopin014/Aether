import React, { type JSX } from "react";
import { type Meta, type StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { DesktopAccountDockView } from "./DesktopAccountDockView";
import { type UserMenuViewSnapshot, type UserMenuViewActions } from "../../menus/UserMenu/UserMenu";
import { MockViewModel, useMockedViewModel } from "../../core/viewmodel";
import { type SetStatusViewSnapshot } from "../../status/SetStatusView";
import { type PresenceSnapshot } from "../../presence/PresenceMenuView";
import {
    type DesktopVoiceControlsViewActions,
    type DesktopVoiceControlsViewSnapshot,
} from "../DesktopVoiceControlsView/DesktopVoiceControlsView";

const statusVm = Object.assign(new MockViewModel<SetStatusViewSnapshot>({}), { setStatus: fn(), clearStatus: fn() });

const presenceVm = Object.assign(
    new MockViewModel<PresenceSnapshot>({ enabled: true, preference: "online", busy: false }),
    {
        setPreference: fn(),
        retry: fn(),
    },
);

const disconnectedVoice: DesktopVoiceControlsViewSnapshot = {
    microphoneMuted: false,
    deafened: false,
    videoEnabled: false,
    screenShareAvailable: true,
    screenSharing: false,
    busy: false,
    panel: null,
    noiseSuppression: true,
    microphoneTest: { active: false, level: null, open: false },
    audioInputs: [],
    audioOutputs: [],
    audioInputId: "",
    audioOutputId: "",
    microphoneVolume: 100,
    speakerVolume: 100,
    connection: {
        state: "disconnected",
        quality: "unknown",
        rttMs: null,
        averageRttMs: null,
        outboundPacketLossPercent: null,
        history: [],
    },
};

function DockStory({
    voice = disconnectedVoice,
    ...snapshot
}: UserMenuViewSnapshot & { voice?: DesktopVoiceControlsViewSnapshot }): JSX.Element {
    const voiceVm = useMockedViewModel<DesktopVoiceControlsViewSnapshot, DesktopVoiceControlsViewActions>(voice, {
        toggleMicrophone: fn(),
        toggleDeafened: fn(),
        toggleVideo: fn(),
        toggleScreenShare: fn(),
        disconnect: fn(),
        showCall: fn(),
        setPanel: fn(),
        setNoiseSuppression: fn(),
        toggleMicrophoneTest: fn(),
        setAudioInput: fn(),
        setAudioOutput: fn(),
        setMicrophoneVolume: fn(),
        setSpeakerVolume: fn(),
        openVoiceSettings: fn(),
    });
    const vm = useMockedViewModel<UserMenuViewSnapshot, UserMenuViewActions>(snapshot, {
        setOpen: fn(),
        editProfile: fn(),
        createAccount: fn(),
        signIn: fn(),
        linkNewDevice: fn(),
        openFeedback: fn(),
        openHomePage: fn(),
        openSecurity: fn(),
        openSettings: fn(),
        clearStatus: fn(),
    });
    return (
        <div style={{ width: 300 }}>
            <DesktopAccountDockView vm={vm} voice={voiceVm} />
        </div>
    );
}

const meta = {
    title: "Desktop/Account dock",
    component: DockStory,
    args: {
        open: false,
        expanded: true,
        displayName: "Alice",
        userId: "@alice:example.org",
        setStatusViewModel: statusVm,
        actions: { editProfile: true, openSettings: true, openSecurity: true, linkNewDevice: true },
    },
} satisfies Meta<typeof DockStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const LongIdentity: Story = {
    args: { displayName: "Alice with a very long display name", userId: "@alice:very-long-homeserver.example.org" },
};
export const RestrictedAccount: Story = { args: { actions: {} } };
export const InVoiceCall: Story = { args: { voice: { ...disconnectedVoice, roomName: "Geral#1" } } };
export const SharingScreen: Story = {
    args: { voice: { ...disconnectedVoice, roomName: "Geral#1", videoEnabled: true, screenSharing: true } },
};

/** Local speech stays visible through the brief pauses between words, and the ring stops at the presence badge. */
export const Speaking: Story = {
    args: {
        presence: presenceVm,
        voice: {
            ...disconnectedVoice,
            roomName: "Geral#1",
            connection: { ...disconnectedVoice.connection, state: "connected", quality: "good" },
            speaking: true,
        },
    },
};

/** Soundboard playback takes priority even while the microphone is active. */
export const PlayingSoundboard: Story = {
    args: {
        presence: presenceVm,
        voice: {
            ...disconnectedVoice,
            roomName: "Geral#1",
            connection: { ...disconnectedVoice.connection, state: "connected", quality: "good" },
            speaking: true,
            soundboardPlaying: true,
        },
    },
};

/** A custom status takes the presence label's place, and the avatar with its voice ring stays round. */
export const WithStatus: Story = {
    args: {
        presence: presenceVm,
        userStatus: { emoji: "📞", text: "On a call" },
        voice: Speaking.args!.voice,
    },
};
