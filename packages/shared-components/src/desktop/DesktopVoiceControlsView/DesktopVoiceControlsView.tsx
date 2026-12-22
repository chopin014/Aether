import React, { type JSX, useCallback, useRef } from "react";
import { IconButton, Text } from "@vector-im/compound-web";
import { ChevronDownIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { VoicePopover } from "./VoicePopover";
import { VoiceNoisePanel } from "./VoiceNoisePanel";
import { VoiceConnectionPanel } from "./VoiceConnectionPanel";
import { VoiceDevicePanel } from "./VoiceDevicePanel";
import {
    AnimatedDeviceIcon,
    HangUpIcon,
    NoiseSuppressionIcon,
    ScreenShareIcon,
    ShareComputerIcon,
    SignalIcon,
} from "../LiveIcons";
import { type VoiceVideoDevice } from "../DesktopVoiceVideoSettingsView/DeviceSelect";
import { SoundboardIcon, SoundboardView, type SoundboardViewModel } from "../SoundboardView";
import { LiveBadge } from "../LiveBadge";
import styles from "./DesktopVoiceControlsView.module.css";

/** A microphone or speaker the device menus offer. */
export type DesktopVoiceDevice = VoiceVideoDevice;

/** Device state and the connected Element Call, if any. */
export interface DesktopVoiceControlsViewSnapshot {
    /** Shared soundboard for the connected call. */
    soundboard?: SoundboardViewModel;
    /** Local microphone activity, smoothed by the call engine. */
    speaking?: boolean;
    /** Local soundboard audio is playing. */
    soundboardPlaying?: boolean;
    microphoneMuted: boolean;
    deafened: boolean;
    /** Whether a moderator muted us in the call's server: the microphone cannot be turned on. */
    serverMuted?: boolean;
    /** Whether a moderator deafened us in the call's server: the call cannot be played. */
    serverDeafened?: boolean;
    /** Whether our camera is on in the connected call. */
    videoEnabled: boolean;
    /** Whether the connected call lets us share our screen. */
    screenShareAvailable: boolean;
    /** Whether we are sharing our screen in the connected call. */
    screenSharing: boolean;
    /** Whether that share is of our computer, for people in the call to play and use, rather than only our screen. */
    computerSharing?: boolean;
    busy: boolean;
    /**
     * The panel currently open: the call's noise suppression or connection details, or the microphone ("input")
     * or speaker ("output") menu of the account row.
     */
    panel: "noise" | "connection" | "input" | "output" | "soundboard" | null;
    /** Whether the call currently uses ANS (Aether Noise Suppression). It always runs at full strength. */
    noiseSuppression: boolean;
    microphoneTest: { active: boolean; level: number | null; open: boolean; error?: "denied" | "unavailable" };
    noiseSuppressionProblem?: "failed" | "overloaded";
    /** Microphones to choose from; listed when the microphone menu opens. */
    audioInputs: readonly DesktopVoiceDevice[];
    /** Speakers to choose from; listed when the speaker menu opens. */
    audioOutputs: readonly DesktopVoiceDevice[];
    audioInputId: string;
    audioOutputId: string;
    /** Percent of the microphone's level that is sent. */
    microphoneVolume: number;
    /** Percent of the call's volume that is played. */
    speakerVolume: number;
    /** Real media transport status; null measurements have not been supplied by the call. */
    connection: {
        state: "connecting" | "connected" | "reconnecting" | "disconnected";
        quality: "unknown" | "good" | "poor" | "bad" | "lost";
        rttMs: number | null;
        averageRttMs: number | null;
        outboundPacketLossPercent: number | null;
        history: readonly (number | null)[];
    };
    roomName?: string;
    /** The server (space) the call's channel belongs to, shown after the channel's name. */
    spaceName?: string;
    error?: string;
}
/** All controls affect the existing Element Call and host media preferences. */
export interface DesktopVoiceControlsViewActions {
    toggleMicrophone: () => Promise<void>;
    toggleDeafened: () => Promise<void>;
    toggleVideo: () => Promise<void>;
    toggleScreenShare: () => Promise<void>;
    disconnect: () => Promise<void>;
    showCall: () => void;
    setPanel: (panel: DesktopVoiceControlsViewSnapshot["panel"]) => void;
    setNoiseSuppression: (enabled: boolean) => Promise<void>;
    toggleMicrophoneTest: () => Promise<void>;
    setAudioInput: (id: string) => Promise<void>;
    setAudioOutput: (id: string) => Promise<void>;
    setMicrophoneVolume: (percent: number) => Promise<void>;
    setSpeakerVolume: (percent: number) => Promise<void>;
    /** Opens the full Voice & Video settings. */
    openVoiceSettings: () => void;
}
/** Presentation contract for the persistent desktop voice controls. */
export type DesktopVoiceControlsViewModel = ViewModel<
    DesktopVoiceControlsViewSnapshot,
    DesktopVoiceControlsViewActions
>;

/**
 * Microphone and playback controls remain available when navigating away from a call. Each has a menu beside it
 * for choosing the device and its volume, as in Discord.
 */
export function DesktopVoiceControlsView({ vm }: { vm: DesktopVoiceControlsViewModel }): JSX.Element {
    const { microphoneMuted, deafened, serverMuted, serverDeafened, busy, panel } = useViewModel(vm);
    const { translate: _t } = useI18n();
    const inputMenu = useRef<HTMLButtonElement>(null);
    const outputMenu = useRef<HTMLButtonElement>(null);
    const closePanel = useCallback(() => vm.setPanel(null), [vm]);
    const devicePanel = panel === "input" || panel === "output" ? panel : null;
    return (
        <div className={styles.buttons}>
            <div className={styles.deviceControl} data-muted={microphoneMuted}>
                <IconButton
                    className={styles.toggle}
                    tooltip={
                        serverMuted
                            ? _t("desktop|voice|server_muted")
                            : microphoneMuted
                              ? _t("desktop|voice|unmute")
                              : _t("desktop|voice|mute")
                    }
                    aria-pressed={microphoneMuted}
                    disabled={busy || serverMuted}
                    onClick={() => void vm.toggleMicrophone()}
                    data-muted={microphoneMuted}
                >
                    <AnimatedDeviceIcon device="microphone" off={microphoneMuted} />
                </IconButton>
                <IconButton
                    ref={inputMenu}
                    className={styles.menuToggle}
                    tooltip={_t("desktop|voice|input_options")}
                    aria-haspopup="dialog"
                    aria-expanded={panel === "input"}
                    onClick={() => vm.setPanel(panel === "input" ? null : "input")}
                >
                    <ChevronDownIcon />
                </IconButton>
            </div>
            <div className={styles.deviceControl} data-muted={deafened || !!serverDeafened}>
                <IconButton
                    className={styles.toggle}
                    tooltip={
                        serverDeafened
                            ? _t("desktop|voice|server_deafened")
                            : deafened
                              ? _t("desktop|voice|undeafen")
                              : _t("desktop|voice|deafen")
                    }
                    aria-pressed={deafened || serverDeafened}
                    disabled={busy || serverDeafened}
                    onClick={() => void vm.toggleDeafened()}
                    data-muted={deafened || !!serverDeafened}
                >
                    <AnimatedDeviceIcon device="headphones" off={deafened || !!serverDeafened} />
                </IconButton>
                <IconButton
                    ref={outputMenu}
                    className={styles.menuToggle}
                    tooltip={_t("desktop|voice|output_options")}
                    aria-haspopup="dialog"
                    aria-expanded={panel === "output"}
                    onClick={() => vm.setPanel(panel === "output" ? null : "output")}
                >
                    <ChevronDownIcon />
                </IconButton>
            </div>
            {devicePanel && (
                <VoicePopover
                    anchor={devicePanel === "input" ? inputMenu : outputMenu}
                    title={_t(devicePanel === "input" ? "desktop|voice|input_options" : "desktop|voice|output_options")}
                    onClose={closePanel}
                    compact
                >
                    <VoiceDevicePanel vm={vm} kind={devicePanel} />
                </VoicePopover>
            )}
        </div>
    );
}

/** How many signal bars a call's connection lights, so its health shows without opening the details. */
function signalBars({
    state,
    quality,
}: Pick<DesktopVoiceControlsViewSnapshot["connection"], "state" | "quality">): 0 | 1 | 2 | 4 {
    if (state === "disconnected" || quality === "lost") return 0;
    if (quality === "bad") return 1;
    if (quality === "poor") return 2;
    return 4;
}

/**
 * The connected call above the account row: status and hang-up, then camera and screen sharing, so the
 * floating call window is only needed to watch a screen share.
 */
export function DesktopVoiceConnectionView({ vm }: { vm: DesktopVoiceControlsViewModel }): JSX.Element | null {
    const {
        roomName,
        spaceName,
        soundboard,
        busy,
        error,
        videoEnabled,
        screenShareAvailable,
        screenSharing,
        computerSharing,
        panel,
        connection,
        noiseSuppression,
    } = useViewModel(vm);
    const soundboardButton = useRef<HTMLButtonElement>(null);
    const noiseButton = useRef<HTMLButtonElement>(null);
    const connectionButton = useRef<HTMLButtonElement>(null);
    const closePanel = useCallback(() => vm.setPanel(null), [vm]);
    const { translate: _t } = useI18n();
    if (!roomName && !error) return null;
    const tone =
        connection.state === "connecting" || connection.state === "reconnecting"
            ? "warning"
            : connection.state === "disconnected" || connection.quality === "bad" || connection.quality === "lost"
              ? "critical"
              : connection.quality === "poor"
                ? "warning"
                : connection.quality === "good"
                  ? "success"
                  : "neutral";
    const status =
        connection.state === "connecting"
            ? _t("desktop|voice|connecting")
            : connection.state === "reconnecting"
              ? _t("desktop|voice|reconnecting")
              : connection.state === "disconnected"
                ? _t("desktop|voice|disconnected")
                : connection.quality === "bad" || connection.quality === "lost"
                  ? _t("desktop|voice|connection_bad")
                  : connection.quality === "poor"
                    ? _t("desktop|voice|connection_poor")
                    : _t("desktop|voice|connected");
    const location = spaceName ? `${roomName} / ${spaceName}` : (roomName ?? "");
    const identityLabel = screenSharing
        ? _t("desktop|voice|connection_live", { status, location })
        : `${status} ${location}`;
    return (
        <div className={styles.connection} data-voice-connected={roomName ? true : undefined} data-tone={tone}>
            {roomName && (
                <>
                    <div className={styles.connectionRow}>
                        <button
                            ref={connectionButton}
                            className={styles.signalButton}
                            type="button"
                            aria-label={_t("desktop|voice|connection_details")}
                            aria-haspopup="dialog"
                            aria-expanded={panel === "connection"}
                            onClick={() => vm.setPanel(panel === "connection" ? null : "connection")}
                        >
                            <SignalIcon
                                className={styles.signalIcon}
                                bars={signalBars(connection)}
                                pending={connection.state === "connecting" || connection.state === "reconnecting"}
                            />
                        </button>
                        <button
                            className={styles.callIdentity}
                            type="button"
                            aria-label={identityLabel}
                            onClick={vm.showCall}
                        >
                            <Text as="span" className={styles.connectedLabel} size="md" weight="medium" role="status">
                                {status}
                            </Text>
                            <span className={styles.locationLine}>
                                {/* While sharing, the user is live to everyone in the channel, as they see them. */}
                                {screenSharing && <LiveBadge aria-hidden="true" data-testid="voice-live" />}
                                <Text as="span" size="xs" className={styles.callLocation}>
                                    {location}
                                </Text>
                            </span>
                        </button>
                        <IconButton
                            ref={noiseButton}
                            className={styles.noiseButton}
                            tooltip={_t("desktop|voice|noise_suppression_title")}
                            aria-haspopup="dialog"
                            aria-expanded={panel === "noise"}
                            data-enabled={noiseSuppression}
                            onClick={() => vm.setPanel(panel === "noise" ? null : "noise")}
                        >
                            <NoiseSuppressionIcon />
                        </IconButton>
                        <IconButton
                            className={styles.hangUp}
                            tooltip={_t("desktop|voice|disconnect")}
                            disabled={busy}
                            onClick={() => void vm.disconnect()}
                        >
                            <HangUpIcon />
                        </IconButton>
                    </div>
                    <div className={styles.mediaRow}>
                        <IconButton
                            tooltip={videoEnabled ? _t("desktop|voice|camera_off") : _t("desktop|voice|camera_on")}
                            aria-pressed={videoEnabled}
                            disabled={busy}
                            onClick={() => void vm.toggleVideo()}
                        >
                            <AnimatedDeviceIcon device="camera" off={false} />
                        </IconButton>
                        {screenShareAvailable && (
                            <IconButton
                                tooltip={
                                    computerSharing
                                        ? _t("desktop|remote_play|stop_sharing_computer")
                                        : screenSharing
                                          ? _t("desktop|voice|stop_screen_share")
                                          : _t("desktop|voice|start_screen_share")
                                }
                                aria-pressed={screenSharing}
                                disabled={busy}
                                onClick={() => void vm.toggleScreenShare()}
                            >
                                {/* The same mode as the call controls show: the computer, or only the screen. */}
                                {computerSharing ? <ShareComputerIcon /> : <ScreenShareIcon />}
                            </IconButton>
                        )}
                        {soundboard && (
                            <IconButton
                                ref={soundboardButton}
                                tooltip={_t("desktop|soundboard|title")}
                                aria-haspopup="dialog"
                                aria-expanded={panel === "soundboard"}
                                onClick={() => vm.setPanel(panel === "soundboard" ? null : "soundboard")}
                            >
                                <SoundboardIcon aria-hidden="true" />
                            </IconButton>
                        )}
                    </div>
                </>
            )}
            {soundboard && panel === "soundboard" && (
                <VoicePopover
                    contentOnly
                    anchor={soundboardButton}
                    title={_t("desktop|soundboard|title")}
                    onClose={closePanel}
                >
                    <SoundboardView vm={soundboard} />
                </VoicePopover>
            )}
            {roomName && (panel === "noise" || panel === "connection") && (
                <VoicePopover
                    anchor={panel === "noise" ? noiseButton : connectionButton}
                    title={_t(
                        panel === "noise"
                            ? "desktop|voice|noise_suppression_title"
                            : "desktop|voice|connection_details",
                    )}
                    onClose={closePanel}
                    compact={panel === "connection"}
                    tabTitle={panel === "connection"}
                >
                    {panel === "noise" ? <VoiceNoisePanel vm={vm} /> : <VoiceConnectionPanel vm={vm} />}
                </VoicePopover>
            )}
            {error && (
                <Text size="sm" role="alert" className={styles.error}>
                    {error}
                </Text>
            )}
        </div>
    );
}
