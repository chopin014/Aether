import React, {
    type JSX,
    type ReactNode,
    type RefObject,
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { Text, useIdColorHash } from "@vector-im/compound-web";
import {
    ChevronDownIcon,
    CloseIcon,
    CollapseIcon,
    ErrorIcon,
    ExpandIcon,
    FullScreenIcon,
    GridIcon,
    SpotlightViewIcon,
    HeadphonesOffSolidIcon,
    MicOffIcon,
    OverflowHorizontalIcon,
    PopOutIcon,
    RaisedHandSolidIcon,
    ShareScreenSolidIcon,
    StopIcon,
    UserAddSolidIcon,
    VoiceCallSolidIcon,
    VolumeOffIcon,
    VolumeOnIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel, type ViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { SoundboardIcon, SoundboardView, type SoundboardViewModel } from "../SoundboardView";
import {
    WATCH_TOGETHER_TILE_ID,
    WatchTogetherIcon,
    WatchTogetherPanel,
    WatchTogetherPlayer,
    type WatchTogetherViewModel,
} from "../WatchTogetherView";
import {
    RemotePlayControlBanner,
    RemotePlayDetachedStatus,
    RemotePlayRequests,
    RemotePlayTileName,
    RemotePlayTileOverlay,
    type RemotePlayShareComputerState,
    type RemotePlayStage,
    type RemotePlayViewModel,
} from "../RemotePlayView";
import { AnimatedDeviceIcon, HangUpIcon, ReactionIcon, ScreenShareIcon, ShareComputerIcon } from "../LiveIcons";
import { VoicePopover } from "../DesktopVoiceControlsView/VoicePopover";
import {
    type DesktopProfileAppearance,
    ProfileDecoration,
    ProfileEffectLayer,
    ProfileName,
} from "../ProfileAppearance";
import { useDominantColour } from "../DesktopProfileIdentity/DesktopProfileIdentity";
import { useCallStageWindow } from "./useCallStageWindow";
import { useCallTileMotion } from "./useCallTileMotion";
import { useCallGridLayout } from "./useCallGridLayout";
import { StreamPreview } from "./StreamPreview";
import { canPopOutVideo, popOutVideo } from "./popOutVideo";
import { VoiceUserMenuView, type VoiceUserMenuViewModel } from "../VoiceUserMenuView";
import { MAX_PLAYBACK_VOLUME_PERCENT } from "../playbackVolume";
import styles from "./DesktopCallStageView.module.css";

/** Lifecycle phase displayed by the stage. */
export type DesktopCallStagePhase = "lobby" | "joining" | "in_call" | "reconnecting" | "ended" | "error";

/** A popover opened from the call controls. */
export type DesktopCallStageMenu = "mic" | "camera" | "screenshare" | "reactions" | "soundboard" | "watch_together";

/** Participant grid or a single focused media tile. */
export type DesktopCallStageLayoutMode = "grid" | "spotlight";

/** Decryption state reported by the retained media engine. */
export type DesktopCallStageEncryptionStatus =
    | "connecting"
    | "okay"
    | "key_missing"
    | "key_invalid"
    | "password_invalid";

/** Attaches a video track without owning or stopping the underlying capture. */
export interface DesktopCallStageVideoAttachment {
    attach(element: HTMLVideoElement): void;
    detach(element: HTMLVideoElement): void;
}

/** An available device and its current selection state. */
export interface DesktopCallStageDeviceOption {
    readonly id: string;
    readonly label: string;
    readonly selected: boolean;
}

/** Requested capture and publication limits for a screen share. */
export interface DesktopCallStageQualityState {
    readonly resolutionHeight: number | null;
    readonly frameRate: number;
    readonly maxBitrate: number | null;
    readonly includeSystemAudio: boolean;
}

/** Maximum screen media quality permitted by the deployment. */
export interface DesktopCallStagePolicyLimits {
    readonly maxResolutionHeight: number | null;
    readonly maxFrameRate: number | null;
    readonly maxBitrate: number | null;
}

/** A fatal engine error and whether its recovery action is supported. */
export interface DesktopCallStageFatalError {
    readonly code: string;
    readonly title: string;
    readonly message: string;
    readonly canReconnect: boolean;
}

/** Presentation data for one participant, including independent microphone playback. */
export interface DesktopCallStageParticipantTile {
    readonly id: string;
    readonly userId: string;
    readonly displayName: string;
    readonly avatarUrl?: string;
    readonly appearance?: DesktopProfileAppearance;
    readonly initialLetter: string;
    readonly local: boolean;
    readonly speaking: boolean;
    /** Sound effects use a blue activity ring, taking precedence over speech. */
    readonly soundboardPlaying?: boolean;
    readonly audioEnabled: boolean;
    readonly videoEnabled: boolean;
    readonly deafened: boolean;
    readonly mirror: boolean;
    readonly waitingForMedia: boolean;
    readonly unencryptedWarning: boolean;
    readonly encryptionStatus: DesktopCallStageEncryptionStatus;
    readonly handRaisedAt: Date | null;
    readonly reactionEmoji: string | null;
    readonly video: DesktopCallStageVideoAttachment | null;
    /** Whether this user muted the person for themselves only. */
    readonly locallyMuted: boolean;
}

/** Someone in a conversation who is not in its call: being rung, or able to be rung again. */
export interface DesktopCallStageCallee {
    readonly userId: string;
    readonly displayName: string;
    readonly avatarUrl?: string;
    readonly initialLetter: string;
    /** Whether the call is ringing them now; otherwise they declined, did not answer, or left. */
    readonly ringing?: boolean;
}

/** Presentation data for one screen stream, including independent stream playback. */
export interface DesktopCallStageScreenShareTile {
    readonly id: string;
    readonly userId: string;
    /** The sharing device's media identity, when known; one person may share from two devices. */
    readonly sharerIdentity?: string;
    readonly displayName: string;
    readonly avatarUrl?: string;
    readonly initialLetter: string;
    readonly local: boolean;
    readonly videoEnabled: boolean;
    readonly audioEnabled: boolean;
    readonly unencryptedWarning: boolean;
    readonly encryptionStatus: DesktopCallStageEncryptionStatus;
    readonly video: DesktopCallStageVideoAttachment | null;
    readonly hasStreamAudioVolumeControl: boolean;
    readonly streamAudioVolumePercent: number;
    readonly streamAudioMuted: boolean;
    /**
     * Whether the user watches this stream. Someone else's stream is offered with a preview and a "Watch Stream"
     * button until they choose to watch it, and they can stop watching it while staying in the call. Absent means
     * watched; the user's own stream is always shown to them.
     */
    readonly watching?: boolean;
}

/** Complete immutable presentation state consumed by the desktop call view. */
export interface DesktopCallStageViewSnapshot {
    /** Soundboard shared with the persistent voice dock. */
    readonly soundboard?: SoundboardViewModel;
    /** The call's shared YouTube and media player. */
    readonly watchTogether?: WatchTogetherViewModel;
    /** Something is queued in the shared player, so it has a tile on the stage. */
    readonly watchTogetherActive?: boolean;
    /** Letting others in the call play the game on a shared screen with their own controllers. */
    readonly remotePlay?: RemotePlayViewModel;
    /**
     * Whether this computer is shared for people in the call to play and use, rather than only its screen shown;
     * absent where it cannot be.
     */
    readonly shareComputer?: RemotePlayShareComputerState;
    /** Conversation calls share the main column with the timeline; channels use the full stage. */
    readonly presentation: "conversation" | "channel";
    readonly phase: DesktopCallStagePhase;
    readonly roomName: string;
    readonly participantCount: number;
    readonly connected: boolean;
    readonly reconnecting: boolean;
    readonly encrypted: boolean;
    readonly keyRotationSuppressed: boolean;
    readonly localAudioEnabled: boolean;
    readonly localVideoEnabled: boolean;
    readonly localDeafened: boolean;
    readonly sharingScreen: boolean;
    readonly canShareScreen: boolean;
    readonly miniMode: boolean;
    readonly isFullscreen: boolean;
    /** The strip of other tiles under a focused one is shown; hiding it gives the focused tile the space. */
    readonly participantsOpen?: boolean;
    readonly layoutMode: DesktopCallStageLayoutMode;
    readonly spotlightTileId: string | null;
    readonly activeMenu: DesktopCallStageMenu | null;
    readonly openTileMenuId: string | null;
    readonly audioInputDevices: readonly DesktopCallStageDeviceOption[];
    readonly audioOutputDevices: readonly DesktopCallStageDeviceOption[];
    readonly videoInputDevices: readonly DesktopCallStageDeviceOption[];
    readonly participants: readonly DesktopCallStageParticipantTile[];
    readonly screenShares: readonly DesktopCallStageScreenShareTile[];
    readonly lobbyPreviewVideo: DesktopCallStageVideoAttachment | null;
    readonly screenShareQuality: DesktopCallStageQualityState;
    readonly screenSharePolicyLimits: DesktopCallStagePolicyLimits;
    readonly fatalError: DesktopCallStageFatalError | null;
    readonly screenShareError: string | null;
    readonly deviceError: string | null;
    readonly needsDevicePermissions: boolean;
    readonly permissionError: string | null;
    readonly supportsReactions: boolean;
    readonly localHandRaised: boolean;
    readonly ringing: "ringing" | "decline" | "timeout" | null;
    /** People the call is ringing; empty once they join, decline or the ringing times out. */
    readonly callees: readonly DesktopCallStageCallee[];
    /** Everyone already in the call, previewed in the lobby before the user joins. */
    readonly lobbyParticipants: readonly DesktopCallStageCallee[];
    /** The people in the call who are live, offered in the lobby so the user can join to watch them. */
    readonly liveStreamers?: readonly DesktopCallStageCallee[];
    /** The menu of the person whose tile menu is open, or null when none is. */
    readonly participantMenu: VoiceUserMenuViewModel | null;
    /** Electron's current display-media callback supplies a video track only. */
    readonly canShareSystemAudio: boolean;
}

/** User actions delegated to the existing call engine and desktop host. */
export interface DesktopCallStageViewActions {
    joinCall(): void;
    returnToLobby(): void;
    requestDevicePermissions(): void;
    toggleRaisedHand(): void;
    sendReaction(emoji: string): void;
    dismissDeviceError(): void;
    leaveCall(): void;
    reconnect(): void;
    toggleLocalAudio(): void;
    /** Deafens or undeafens this device, as the voice controls do. */
    toggleDeafened?(): void;
    toggleLocalVideo(): void;
    toggleScreenShare(): void;
    startScreenShareWithQuality(quality: Partial<DesktopCallStageQualityState>): void;
    /**
     * Shares this computer so people in the call can play and use it: starts a screen share with its sound, unless one
     * is on, and lets them ask to join.
     */
    shareComputer?(): void;
    /** Stops sharing this computer, screen share and all. */
    stopSharingComputer?(): void;
    /** Goes from sharing this computer to only showing its screen: people watch but no longer play or use it. */
    shareScreenOnly?(): void;
    updateScreenShareQuality(quality: Partial<DesktopCallStageQualityState>): void;
    dismissScreenShareError(): void;
    selectAudioInput(deviceId: string): void;
    selectAudioOutput(deviceId: string): void;
    selectVideoInput(deviceId: string): void;
    setActiveMenu(menu: DesktopCallStageMenu | null): void;
    setOpenTileMenuId(tileId: string | null): void;
    setSpotlightTileId(tileId: string | null): void;
    /** Shows or hides the strip of other tiles under a focused one. */
    setParticipantsOpen?(open: boolean): void;
    setLayoutMode(mode: DesktopCallStageLayoutMode): void;
    setScreenShareAudioVolume(tileId: string, volumePercent: number): void;
    toggleScreenShareAudioMuted(tileId: string): void;
    /** Starts watching someone's stream, and brings it into view. */
    watchStream?(tileId: string): void;
    /** Stops watching a stream while staying in the call: the stage goes back to the call as it was. */
    stopWatchingStream?(tileId: string): void;
    /** Joins the call from its lobby to watch someone's stream. */
    watchStreamOf?(userId: string): void;
    openInviteDialog(): void;
    /** Rings the people of a conversation who are not in its call again. */
    ringAgain?(): void;
    showRoomChat(): void;
    toggleFullscreen(stageElement?: HTMLElement | null): void;
    renderAudioElement(): ReactNode;
}

/** Observable desktop call presentation and its supported user actions. */
export type DesktopCallStageViewModel = ViewModel<DesktopCallStageViewSnapshot, DesktopCallStageViewActions>;

function AttachedVideo({
    attachment,
    mirror,
    screenShare,
    testId,
}: {
    attachment: DesktopCallStageVideoAttachment;
    mirror?: boolean;
    screenShare?: boolean;
    testId: string;
}): JSX.Element {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    useEffect(() => {
        const el = videoRef.current;
        if (!el) return;
        attachment.attach(el);
        return () => {
            attachment.detach(el);
        };
    }, [attachment]);
    return (
        <video
            ref={videoRef}
            className={styles.videoElement}
            data-mirror={mirror ? "true" : undefined}
            data-remote-play-video={screenShare ? "call" : undefined}
            data-testid={testId}
            autoPlay
            playsInline
            muted
        />
    );
}

interface StagePopoverProps {
    anchor: RefObject<HTMLElement | null>;
    placement: "above" | "below-end";
    ariaLabel: string;
    testId?: string;
    className: string;
    onClose: () => void;
    children: ReactNode;
}

function StagePopover({
    anchor,
    placement,
    ariaLabel,
    testId,
    className,
    onClose,
    children,
}: StagePopoverProps): JSX.Element {
    const panelRef = useRef<HTMLDivElement | null>(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    const [position, setPosition] = useState<{ left: number; top: number }>({ left: 12, top: 12 });

    useLayoutEffect(() => {
        const trigger = anchor.current;
        const ownerDocument = trigger?.ownerDocument ?? document;
        const ownerWindow = ownerDocument.defaultView ?? window;
        const updatePosition = (): void => {
            const panel = panelRef.current;
            if (!trigger || !panel) return;
            const rect = trigger.getBoundingClientRect();
            const { width, height } = panel.getBoundingClientRect();
            const gutter = 12;
            const rawLeft = placement === "above" ? rect.left + rect.width / 2 - width / 2 : rect.right - width;
            const rawTop = placement === "above" ? rect.top - height - 10 : rect.bottom + 8;
            setPosition({
                left: Math.max(gutter, Math.min(rawLeft, ownerWindow.innerWidth - width - gutter)),
                top: Math.max(gutter, Math.min(rawTop, ownerWindow.innerHeight - height - gutter)),
            });
        };
        updatePosition();
        const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(updatePosition);
        if (panelRef.current) observer?.observe(panelRef.current);
        ownerWindow.addEventListener("resize", updatePosition);
        ownerWindow.addEventListener("scroll", updatePosition, true);
        const element = panelRef.current;
        let returnFocus = true;
        element?.focus();

        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target;
            if (target && !panelRef.current?.contains(target as Node) && !trigger?.contains(target as Node)) {
                returnFocus = false;
                closeRef.current();
            }
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeRef.current();
            trigger?.focus();
        };
        ownerDocument.addEventListener("pointerdown", onPointerDown);
        ownerDocument.addEventListener("keydown", onKeyDown, true);
        return () => {
            observer?.disconnect();
            ownerWindow.removeEventListener("resize", updatePosition);
            ownerWindow.removeEventListener("scroll", updatePosition, true);
            ownerDocument.removeEventListener("pointerdown", onPointerDown);
            ownerDocument.removeEventListener("keydown", onKeyDown, true);
            if (returnFocus && element?.contains(ownerDocument.activeElement)) {
                trigger?.focus();
            }
        };
    }, [anchor, placement]);

    const ownerDocument = anchor.current?.ownerDocument ?? document;
    const portalRoot = ownerDocument.fullscreenElement ?? ownerDocument.body;

    const content = (
        <div
            ref={panelRef}
            role="dialog"
            aria-label={ariaLabel}
            data-testid={testId}
            tabIndex={-1}
            className={className}
            style={{ position: "fixed", left: position.left, top: position.top }}
        >
            {children}
        </div>
    );

    return portalRoot ? createPortal(content, portalRoot) : content;
}

const FPS_OPTIONS: readonly number[] = [15, 30, 60];
/** How long the mouse rests in fullscreen before the controls fade. */
const FULLSCREEN_IDLE_MS = 2500;

interface DesktopCallStageViewProps {
    /** Observes the retained call and executes its actions. */
    vm: DesktopCallStageViewModel;
}

/** A participant surface reuses the person's profile colours and motion preferences. */
function ParticipantSurface({
    tile,
    children,
    onHover,
    animate,
}: {
    tile: DesktopCallStageParticipantTile;
    animate: boolean;
    children: (live: boolean) => ReactNode;
    onHover: (id: string | null) => void;
}): JSX.Element {
    const surface = useRef<HTMLDivElement>(null);
    const live = useCallTileMotion(surface, animate);
    const colour = useIdColorHash(tile.userId);
    const dominant = useDominantColour(tile.avatarUrl, !tile.appearance?.theme);
    const tileStyle = {
        "--profile-motion": live ? "running" : "paused",
        "--call-tile-colour": tile.appearance?.theme?.primary ?? dominant ?? `var(--cpd-color-bg-decorative-${colour})`,
        "--call-tile-accent": tile.appearance?.theme?.accent ?? dominant ?? `var(--cpd-color-bg-decorative-${colour})`,
    };
    return (
        <div
            ref={surface}
            className={styles.tile}
            style={tileStyle as React.CSSProperties}
            data-kind="participant"
            data-video={tile.videoEnabled ? "true" : undefined}
            data-participant-id={tile.userId}
            data-speaking={tile.speaking ? "true" : undefined}
            data-soundboard={tile.soundboardPlaying || undefined}
            data-testid="videoTile"
            onMouseEnter={() => onHover(tile.id)}
            onMouseLeave={() => onHover(null)}
        >
            {children(live)}
        </div>
    );
}

/** The most people the lobby previews; anyone beyond them is counted on the last tile. */
const LOBBY_PREVIEW_LIMIT = 4;

/** One person already in the call, as a small tile in their profile colour, like Discord's voice lobby. */
function LobbyTile({ person }: { person: DesktopCallStageCallee }): JSX.Element {
    const colour = useIdColorHash(person.userId);
    const dominant = useDominantColour(person.avatarUrl, true);
    return (
        <div
            className={styles.lobbyTile}
            style={
                {
                    "--call-tile-colour": dominant ?? `var(--cpd-color-bg-decorative-${colour})`,
                } as React.CSSProperties
            }
            title={person.displayName}
            data-testid="lobby-participant"
        >
            <div className={styles.lobbyTileAvatar}>
                {person.avatarUrl ? (
                    <img src={person.avatarUrl} alt="" className={styles.avatarImage} />
                ) : (
                    <span>{person.initialLetter}</span>
                )}
            </div>
        </div>
    );
}

/** A small grid previewing who is already in the call. */
function LobbyPreview({ people }: { people: readonly DesktopCallStageCallee[] }): JSX.Element {
    const { translate: _t } = useI18n();
    const overflow = people.length > LOBBY_PREVIEW_LIMIT;
    const shown = overflow ? people.slice(0, LOBBY_PREVIEW_LIMIT - 1) : people;
    return (
        <div className={styles.lobbyPreview} data-count={Math.min(people.length, LOBBY_PREVIEW_LIMIT)}>
            {shown.map((person) => (
                <LobbyTile key={person.userId} person={person} />
            ))}
            {overflow && (
                <div className={styles.lobbyTile} data-more="true">
                    <span className={styles.lobbyMore}>
                        {_t("desktop|call_stage|lobby_more", { number: people.length - shown.length })}
                    </span>
                </div>
            )}
        </div>
    );
}

/** Who is in the call, by name, as Discord's lobby says it. */
function lobbySummary(snapshot: DesktopCallStageViewSnapshot, _t: ReturnType<typeof useI18n>["translate"]): string {
    const [first, second] = snapshot.lobbyParticipants;
    const count = snapshot.lobbyParticipants.length;
    if (count === 1) return _t("desktop|call_stage|lobby_in_voice_one", { name: first.displayName });
    if (count === 2) {
        return _t("desktop|call_stage|lobby_in_voice_two", { first: first.displayName, second: second.displayName });
    }
    if (count > 2) {
        return _t("desktop|call_stage|lobby_in_voice_many", {
            first: first.displayName,
            second: second.displayName,
            count: count - 2,
        });
    }
    return snapshot.participantCount > 0
        ? _t("desktop|call_stage|lobby_participants", { count: snapshot.participantCount })
        : _t("desktop|call_stage|lobby_empty");
}

/** Aether call presentation. Media capture, publication and playback remain owned by the call engine. */
export function DesktopCallStageView({ vm }: DesktopCallStageViewProps): JSX.Element {
    const { translate: _t } = useI18n();
    const snapshot = useViewModel(vm);
    const { popoutWindow, openPopout, canPopout, popoutFailed } = useCallStageWindow();
    const stageRef = useRef<HTMLDivElement | null>(null);
    const cameraMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
    const screenShareMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
    const soundboardTriggerRef = useRef<HTMLButtonElement>(null);
    const closeSoundboard = useCallback(() => vm.setActiveMenu(null), [vm]);
    const watchTogetherTriggerRef = useRef<HTMLButtonElement>(null);
    const watchTogetherSlotRef = useRef<HTMLDivElement>(null);
    const reactionsMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
    const micMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
    const tileMenuTriggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
    const tileMenuAnchors = useRef<Map<string, RefObject<HTMLElement | null>>>(new Map());
    const [hoveredTileId, setHoveredTileId] = useState<string | null>(null);
    const [participantMenuPoint, setParticipantMenuPoint] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
    /** Opens a person's menu at a point: the pointer for a right click, or below the tile's options button. */
    /** Double-clicking a tile shows it alone, fullscreen, as in a video player; doing it again goes back. */
    const focusFullscreen = (tileId: string): void => {
        if (!snapshot.isFullscreen) vm.setSpotlightTileId(tileId);
        vm.toggleFullscreen(stageRef.current);
    };
    /** What a game played on a screen share tile can do with the stage around it. */
    const remotePlayStage = (tile: DesktopCallStageScreenShareTile): RemotePlayStage => ({
        fullscreen: snapshot.isFullscreen && snapshot.spotlightTileId === tile.id,
        toggleFullscreen: () => focusFullscreen(tile.id),
        volumePercent: tile.hasStreamAudioVolumeControl
            ? tile.streamAudioMuted
                ? 0
                : tile.streamAudioVolumePercent
            : null,
        setVolume: (percent) => vm.setScreenShareAudioVolume(tile.id, percent),
        micMuted: !snapshot.localAudioEnabled,
        toggleMic: () => vm.toggleLocalAudio(),
        deafened: snapshot.localDeafened,
        toggleDeafened: vm.toggleDeafened ? () => vm.toggleDeafened?.() : undefined,
        members: snapshot.participants.map((participant) => ({
            id: participant.id,
            userId: participant.userId,
            displayName: participant.displayName,
            avatarUrl: participant.avatarUrl,
            initialLetter: participant.initialLetter,
            speaking: participant.speaking,
            muted: !participant.audioEnabled,
            deafened: participant.deafened,
        })),
    });
    const openParticipantMenu = (tileId: string, point: { x: number; y: number }): void => {
        setParticipantMenuPoint(point);
        vm.setOpenTileMenuId(tileId);
    };

    const validValues = (values: readonly (number | null)[]): number[] =>
        [
            ...new Set(
                values.filter(
                    (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0,
                ),
            ),
        ].sort((a, b) => a - b);
    const resolutionOptions = [
        ...validValues([
            720,
            1080,
            1440,
            snapshot.screenShareQuality.resolutionHeight,
            snapshot.screenSharePolicyLimits.maxResolutionHeight,
        ]).map((height) => ({ key: `${height}p`, label: `${height}p`, value: height as number | null })),
        { key: "Source", label: _t("desktop|call_stage|resolution_source"), value: null },
    ];
    const frameRateOptions = validValues([
        ...FPS_OPTIONS,
        snapshot.screenShareQuality.frameRate,
        snapshot.screenSharePolicyLimits.maxFrameRate,
    ]);
    const bitrateOptions = [
        { key: "Auto", label: _t("desktop|call_stage|bitrate_auto"), value: null as number | null },
        ...validValues([
            1_500_000,
            3_500_000,
            6_000_000,
            snapshot.screenShareQuality.maxBitrate,
            snapshot.screenSharePolicyLimits.maxBitrate,
        ]).map((bitrate) => ({
            key: String(bitrate),
            label: bitrate >= 1_000_000 ? `${bitrate / 1_000_000} Mbps` : `${bitrate / 1000} kbps`,
            value: bitrate as number | null,
        })),
    ];

    const getTileTriggerRef = (tileId: string): RefObject<HTMLElement | null> => {
        let anchor = tileMenuAnchors.current.get(tileId);
        if (!anchor) {
            // Keep the popover effect mounted while playback volume snapshots change.
            anchor = {
                get current(): HTMLElement | null {
                    return tileMenuTriggerRefs.current.get(tileId) ?? stageRef.current;
                },
            };
            tileMenuAnchors.current.set(tileId, anchor);
        }
        return anchor;
    };

    /**
     * Someone's stream the user does not watch: a preview of it, and a button to watch it. Watching it is the user's
     * choice, as in Discord, and stopping brings this back.
     */
    const renderStreamOffer = (tile: DesktopCallStageScreenShareTile, compact: boolean): JSX.Element => (
        <div
            key={tile.id}
            className={styles.tile}
            data-kind="screen_share"
            data-watching="false"
            data-compact={compact || undefined}
            data-screenshare-id={tile.userId}
            data-testid={`call-tile-stream-offer-${tile.userId}`}
        >
            {/* The whole tile watches the stream on a click; the button below is the one to reach by keyboard. */}
            <button
                type="button"
                className={styles.tileClickSurface}
                tabIndex={-1}
                aria-hidden="true"
                onClick={() => vm.watchStream?.(tile.id)}
            />
            {tile.video && tile.videoEnabled && (
                <StreamPreview attachment={tile.video} testId={`stream-preview-${tile.userId}`} />
            )}
            <div className={styles.streamOffer}>
                <div className={styles.avatarCircle}>
                    {tile.avatarUrl ? (
                        <img src={tile.avatarUrl} alt="" className={styles.avatarImage} />
                    ) : (
                        <span>{tile.initialLetter}</span>
                    )}
                </div>
                <Text size="sm" weight="semibold" className={styles.streamOfferTitle}>
                    {_t("desktop|call_stage|user_is_live", { name: tile.displayName })}
                </Text>
                <button
                    type="button"
                    className={styles.watchStreamButton}
                    aria-label={_t("desktop|call_stage|watch_stream_of", { name: tile.displayName })}
                    data-testid={`stream-watch-${tile.userId}`}
                    onClick={() => vm.watchStream?.(tile.id)}
                >
                    {_t("desktop|call_stage|watch_stream")}
                </button>
            </div>
            <div className={styles.tileTopBar}>
                <div className={styles.tileBadgeGroup}>
                    <span className={styles.liveBadge}>{_t("desktop|call_stage|live_badge")}</span>
                </div>
            </div>
        </div>
    );

    const renderScreenShareTile = (
        tile: DesktopCallStageScreenShareTile,
        isSpotlight: boolean,
        preview = false,
    ): JSX.Element => {
        if (!tile.local && tile.watching === false) return renderStreamOffer(tile, preview);
        const isMenuOpen = snapshot.openTileMenuId === tile.id;
        /** Stopping comes first among a stream's actions: it is how the user gets back to the call. */
        const stopLabel = tile.local
            ? _t("desktop|call_stage|stop_stream_btn")
            : _t("desktop|call_stage|stop_watching_user", { name: tile.displayName });
        const stop = (): void => {
            if (!tile.local) vm.stopWatchingStream?.(tile.id);
            else if (snapshot.shareComputer === "on" || snapshot.shareComputer === "starting")
                vm.stopSharingComputer?.();
            else vm.toggleScreenShare();
        };
        const canStop = tile.local ? snapshot.sharingScreen : !!vm.stopWatchingStream;
        const streamVolumePercent = tile.streamAudioMuted ? 0 : tile.streamAudioVolumePercent;
        const qualityLabel = snapshot.screenShareQuality.resolutionHeight
            ? `${snapshot.screenShareQuality.resolutionHeight}p ${snapshot.screenShareQuality.frameRate}fps`
            : `${snapshot.screenShareQuality.frameRate}fps`;
        const shareName = (
            <>
                <ShareScreenSolidIcon width={14} height={14} />
                <span className={styles.nameBadgeText}>
                    {tile.local
                        ? _t("desktop|call_stage|your_stream_suffix", { name: tile.displayName })
                        : tile.displayName}
                </span>
            </>
        );
        return (
            <div
                key={tile.id}
                className={styles.tile}
                data-kind="screen_share"
                data-focused={snapshot.spotlightTileId === tile.id ? "true" : undefined}
                data-screenshare-id={tile.userId}
                data-testid={`call-tile-screenshare-${tile.userId}`}
                onMouseEnter={() => setHoveredTileId(tile.id)}
                onMouseLeave={() => setHoveredTileId((prev) => (prev === tile.id ? null : prev))}
            >
                <button
                    type="button"
                    className={styles.tileClickSurface}
                    aria-label={_t("desktop|call_stage|stream_tile_aria", { name: tile.displayName })}
                    onClick={() => vm.setSpotlightTileId(isSpotlight ? null : tile.id)}
                    onDoubleClick={() => focusFullscreen(tile.id)}
                    onContextMenu={(e) => {
                        if (tile.hasStreamAudioVolumeControl && !preview) {
                            e.preventDefault();
                            vm.setOpenTileMenuId(isMenuOpen ? null : tile.id);
                        }
                    }}
                />
                {tile.video && tile.videoEnabled ? (
                    <AttachedVideo
                        attachment={tile.video}
                        screenShare
                        testId={
                            preview ? `screenshare-preview-video-${tile.userId}` : `screenshare-video-${tile.userId}`
                        }
                    />
                ) : (
                    <div className={styles.avatarFallback}>
                        <div className={styles.avatarCircle}>
                            <ShareScreenSolidIcon />
                        </div>
                        <Text size="sm" weight="medium">
                            {tile.local
                                ? _t("desktop|call_stage|your_stream_watching")
                                : _t("desktop|call_stage|stream_of_user", { name: tile.displayName })}
                        </Text>
                    </div>
                )}
                <div className={styles.tileTopBar}>
                    <div className={styles.tileBadgeGroup}>
                        <span className={styles.liveBadge}>{_t("desktop|call_stage|live_badge")}</span>
                        {tile.local && <span className={styles.qualityBadge}>{qualityLabel}</span>}
                    </div>
                    {!preview && (
                        <div className={styles.tileActions}>
                            {!isSpotlight && canStop && (
                                <button
                                    type="button"
                                    className={styles.tileActionBtn}
                                    aria-label={stopLabel}
                                    title={stopLabel}
                                    data-testid={`stream-stop-${tile.userId}`}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        stop();
                                    }}
                                >
                                    {tile.local ? <StopIcon /> : <CloseIcon />}
                                </button>
                            )}
                            {tile.hasStreamAudioVolumeControl && (
                                <>
                                    {!isSpotlight && (
                                        <button
                                            type="button"
                                            className={styles.tileActionBtn}
                                            aria-label={
                                                tile.streamAudioMuted
                                                    ? _t("desktop|call_stage|unmute_stream_audio", {
                                                          name: tile.displayName,
                                                      })
                                                    : _t("desktop|call_stage|mute_stream_audio", {
                                                          name: tile.displayName,
                                                      })
                                            }
                                            data-testid={`screenshare-audio-mute-${tile.userId}`}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                vm.toggleScreenShareAudioMuted(tile.id);
                                            }}
                                        >
                                            {tile.streamAudioMuted || tile.streamAudioVolumePercent === 0 ? (
                                                <VolumeOffIcon />
                                            ) : (
                                                <VolumeOnIcon />
                                            )}
                                        </button>
                                    )}
                                    <button
                                        ref={(el) => {
                                            if (el) tileMenuTriggerRefs.current.set(tile.id, el);
                                            else tileMenuTriggerRefs.current.delete(tile.id);
                                        }}
                                        type="button"
                                        className={styles.tileActionBtn}
                                        aria-label={_t("desktop|call_stage|stream_volume_options", {
                                            name: tile.displayName,
                                        })}
                                        aria-expanded={isMenuOpen}
                                        data-testid={`screenshare-volume-menu-btn-${tile.userId}`}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            vm.setOpenTileMenuId(isMenuOpen ? null : tile.id);
                                        }}
                                    >
                                        <OverflowHorizontalIcon />
                                    </button>
                                </>
                            )}
                            <button
                                type="button"
                                className={styles.tileActionBtn}
                                aria-label={
                                    isSpotlight
                                        ? _t("desktop|call_stage|restore_grid")
                                        : _t("desktop|call_stage|expand_stream")
                                }
                                onClick={(e) => {
                                    e.stopPropagation();
                                    vm.setSpotlightTileId(isSpotlight ? null : tile.id);
                                }}
                            >
                                {isSpotlight ? <CollapseIcon /> : <ExpandIcon />}
                            </button>
                            {!tile.local && canPopOutVideo() && (
                                <button
                                    type="button"
                                    className={styles.tileActionBtn}
                                    aria-label={_t("desktop|call_stage|pop_out_stream")}
                                    title={_t("desktop|call_stage|pop_out_stream")}
                                    data-testid={`stream-pop-out-${tile.userId}`}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        void popOutVideo(e.currentTarget.closest('[data-kind="screen_share"]'));
                                    }}
                                >
                                    <PopOutIcon />
                                </button>
                            )}
                            <button
                                type="button"
                                className={styles.tileActionBtn}
                                aria-label={
                                    snapshot.isFullscreen && isSpotlight
                                        ? _t("desktop|call_stage|exit_fullscreen")
                                        : _t("desktop|call_stage|fullscreen")
                                }
                                title={
                                    snapshot.isFullscreen && isSpotlight
                                        ? _t("desktop|call_stage|exit_fullscreen")
                                        : _t("desktop|call_stage|fullscreen")
                                }
                                data-testid={`stream-fullscreen-${tile.userId}`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    focusFullscreen(tile.id);
                                }}
                            >
                                <FullScreenIcon />
                            </button>
                        </div>
                    )}
                </div>
                {!preview && isMenuOpen && tile.hasStreamAudioVolumeControl && (
                    <StagePopover
                        anchor={getTileTriggerRef(tile.id)}
                        placement="below-end"
                        ariaLabel={_t("desktop|call_stage|stream_volume_options", { name: tile.displayName })}
                        testId={`screenshare-volume-popover-${tile.userId}`}
                        className={styles.tileVolumePopover}
                        onClose={() => vm.setOpenTileMenuId(null)}
                    >
                        <div className={styles.volumeRow}>
                            <Text size="xs" weight="semibold">
                                {_t("desktop|call_stage|stream_volume_title")}
                            </Text>
                            <Text size="xs">{tile.streamAudioMuted ? "0%" : `${tile.streamAudioVolumePercent}%`}</Text>
                        </div>
                        <div className={styles.volumeSliderRow}>
                            <button
                                type="button"
                                className={styles.tileActionBtn}
                                aria-label={
                                    tile.streamAudioMuted
                                        ? _t("desktop|call_stage|unmute_stream_audio", { name: tile.displayName })
                                        : _t("desktop|call_stage|mute_stream_audio", { name: tile.displayName })
                                }
                                onClick={() => vm.toggleScreenShareAudioMuted(tile.id)}
                            >
                                {tile.streamAudioMuted || tile.streamAudioVolumePercent === 0 ? (
                                    <VolumeOffIcon />
                                ) : (
                                    <VolumeOnIcon />
                                )}
                            </button>
                            <input
                                type="range"
                                min={0}
                                max={MAX_PLAYBACK_VOLUME_PERCENT}
                                step={1}
                                value={tile.streamAudioMuted ? 0 : tile.streamAudioVolumePercent}
                                aria-label={_t("desktop|call_stage|stream_volume_slider_aria", {
                                    name: tile.displayName,
                                })}
                                data-testid={`screenshare-volume-slider-${tile.userId}`}
                                className={styles.volumeSlider}
                                onChange={(e) => vm.setScreenShareAudioVolume(tile.id, Number(e.target.value))}
                            />
                        </div>
                    </StagePopover>
                )}
                {!preview && snapshot.remotePlay && (
                    <RemotePlayTileOverlay
                        vm={snapshot.remotePlay}
                        share={tile.sharerIdentity ?? tile.userId}
                        displayName={tile.displayName}
                        local={tile.local}
                        stage={tile.local ? undefined : remotePlayStage(tile)}
                    />
                )}
                <div className={styles.tileBottomBar}>
                    <div className={styles.nameBadge}>
                        {snapshot.remotePlay ? (
                            <RemotePlayTileName
                                vm={snapshot.remotePlay}
                                share={tile.sharerIdentity ?? tile.userId}
                                displayName={tile.displayName}
                                local={tile.local}
                                textClassName={styles.nameBadgeText}
                            >
                                {shareName}
                            </RemotePlayTileName>
                        ) : (
                            shareName
                        )}
                    </div>
                    {isSpotlight && !isMenuOpen && tile.hasStreamAudioVolumeControl && (
                        <div
                            className={styles.streamVolumeControl}
                            data-muted={streamVolumePercent === 0 ? "true" : undefined}
                        >
                            <button
                                type="button"
                                className={styles.streamVolumeButton}
                                aria-label={
                                    tile.streamAudioMuted
                                        ? _t("desktop|call_stage|unmute_stream_audio", { name: tile.displayName })
                                        : _t("desktop|call_stage|mute_stream_audio", { name: tile.displayName })
                                }
                                onClick={() => vm.toggleScreenShareAudioMuted(tile.id)}
                            >
                                {streamVolumePercent === 0 ? <VolumeOffIcon /> : <VolumeOnIcon />}
                            </button>
                            <div className={styles.streamVolumePanel}>
                                <input
                                    type="range"
                                    min={0}
                                    max={MAX_PLAYBACK_VOLUME_PERCENT}
                                    step={1}
                                    className={styles.streamVolumeSlider}
                                    style={
                                        {
                                            "--stream-volume": `${(streamVolumePercent / MAX_PLAYBACK_VOLUME_PERCENT) * 100}%`,
                                        } as React.CSSProperties
                                    }
                                    value={streamVolumePercent}
                                    aria-label={_t("desktop|call_stage|stream_volume_slider_aria", {
                                        name: tile.displayName,
                                    })}
                                    onChange={(event) =>
                                        vm.setScreenShareAudioVolume(tile.id, Number(event.target.value))
                                    }
                                />
                                <span className={styles.streamVolumeValue} aria-hidden="true">
                                    {streamVolumePercent}
                                </span>
                            </div>
                        </div>
                    )}
                    {isSpotlight && !preview && canStop && (
                        <button
                            type="button"
                            className={styles.stopStreamPill}
                            data-local={tile.local || undefined}
                            data-testid={`stream-stop-${tile.userId}`}
                            aria-label={stopLabel}
                            onClick={stop}
                        >
                            {tile.local ? <StopIcon /> : <CloseIcon />}
                            {tile.local
                                ? _t("desktop|call_stage|stop_stream_btn")
                                : _t("desktop|call_stage|stop_watching")}
                        </button>
                    )}
                </div>
            </div>
        );
    };

    /** Someone in a conversation who is not in its call: being rung, or with a button to ring them again. */
    const renderCalleeTile = (callee: DesktopCallStageCallee): JSX.Element => {
        const ringing = callee.ringing !== false;
        return (
            <div
                key={callee.userId}
                className={styles.tile}
                data-kind="callee"
                data-ringing={ringing ? "true" : "false"}
                data-testid="callee-tile"
                // A ringing callee is only a picture; one who can be rung again holds a button.
                role={ringing ? "img" : "group"}
                aria-label={
                    ringing
                        ? _t("desktop|call_stage|calling_user", { name: callee.displayName })
                        : _t("desktop|call_stage|not_in_call_user", { name: callee.displayName })
                }
            >
                <div className={styles.avatarFallback}>
                    <div className={styles.calleeAvatar}>
                        <div className={styles.avatarCircle}>
                            {callee.avatarUrl ? (
                                <img src={callee.avatarUrl} alt="" className={styles.avatarImage} />
                            ) : (
                                <span>{callee.initialLetter}</span>
                            )}
                        </div>
                    </div>
                    {!ringing && vm.ringAgain && (
                        <button
                            type="button"
                            className={styles.ringButton}
                            onClick={vm.ringAgain}
                            data-testid="callee-ring"
                        >
                            <VoiceCallSolidIcon aria-hidden="true" />
                            {_t("desktop|call_stage|ring")}
                        </button>
                    )}
                </div>
            </div>
        );
    };

    const renderParticipantTile = (tile: DesktopCallStageParticipantTile, isSpotlight: boolean): JSX.Element => {
        const isMenuOpen = snapshot.openTileMenuId === tile.id;
        return (
            <ParticipantSurface
                key={tile.id}
                tile={tile}
                onHover={setHoveredTileId}
                animate={!snapshot.miniMode || Boolean(popoutWindow)}
            >
                {(live) => (
                    <>
                        <button
                            type="button"
                            className={styles.tileClickSurface}
                            aria-label={_t("desktop|call_stage|participant_tile_aria", { name: tile.displayName })}
                            onClick={() => vm.setSpotlightTileId(isSpotlight ? null : tile.id)}
                            onDoubleClick={() => focusFullscreen(tile.id)}
                            onContextMenu={(e) => {
                                e.preventDefault();
                                openParticipantMenu(tile.id, { x: e.clientX, y: e.clientY });
                            }}
                        />
                        {tile.video && tile.videoEnabled ? (
                            <AttachedVideo
                                attachment={tile.video}
                                mirror={tile.mirror}
                                testId={`participant-video-${tile.userId}`}
                            />
                        ) : (
                            <div className={styles.avatarFallback}>
                                {tile.appearance?.effect && (
                                    // A grid of tiles can hold many effects at once, so they move only while the stage is active, and at a
                                    // calmer frame rate.
                                    <ProfileEffectLayer
                                        id={tile.appearance.effect}
                                        seed={tile.userId}
                                        live={live}
                                        fps={30}
                                    />
                                )}
                                <div className={styles.decoratedAvatar}>
                                    <div className={styles.avatarCircle}>
                                        {(live && tile.appearance?.avatarAnimatedUrl) || tile.avatarUrl ? (
                                            <img
                                                src={(live && tile.appearance?.avatarAnimatedUrl) || tile.avatarUrl}
                                                alt={tile.displayName}
                                                className={styles.avatarImage}
                                            />
                                        ) : (
                                            <span>{tile.initialLetter}</span>
                                        )}
                                    </div>
                                    {tile.appearance?.decoration && (
                                        <ProfileDecoration id={tile.appearance.decoration} />
                                    )}
                                </div>
                                {tile.waitingForMedia && (
                                    <Text size="xs" className={styles.waitingLabel}>
                                        {_t("desktop|call_stage|waiting_for_media")}
                                    </Text>
                                )}
                            </div>
                        )}
                        <div className={styles.tileTopBar}>
                            <div />
                            <div className={styles.tileActions}>
                                <button
                                    type="button"
                                    className={styles.tileActionBtn}
                                    aria-label={_t("desktop|call_stage|participant_options", {
                                        name: tile.displayName,
                                    })}
                                    aria-haspopup="menu"
                                    aria-expanded={isMenuOpen}
                                    data-testid={`participant-menu-btn-${tile.userId}`}
                                    data-voice-user-menu-toggle=""
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        if (isMenuOpen) {
                                            vm.setOpenTileMenuId(null);
                                            return;
                                        }
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        openParticipantMenu(tile.id, { x: rect.left, y: rect.bottom + 4 });
                                    }}
                                >
                                    <OverflowHorizontalIcon />
                                </button>
                            </div>
                        </div>
                        <div className={styles.tileBottomBar}>
                            <div className={styles.nameBadge} data-testid="name_tag">
                                <ProfileName className={styles.nameBadgeText} nameStyle={tile.appearance?.nameStyle}>
                                    {tile.displayName}
                                </ProfileName>
                                {tile.reactionEmoji && <span>{tile.reactionEmoji}</span>}
                                {tile.handRaisedAt && (
                                    <span
                                        title={_t("desktop|call_stage|hand_raised")}
                                        aria-label={_t("desktop|call_stage|hand_raised")}
                                    >
                                        🖐️
                                    </span>
                                )}
                            </div>
                            <div className={styles.statusIcons}>
                                {tile.locallyMuted && (
                                    <span
                                        className={styles.statusIconBadge}
                                        title={_t("desktop|call_stage|muted_by_you_badge")}
                                        aria-label={_t("desktop|call_stage|muted_by_you_badge")}
                                    >
                                        <VolumeOffIcon />
                                    </span>
                                )}
                                {!tile.audioEnabled && (
                                    <span
                                        className={styles.statusIconBadge}
                                        title={_t("desktop|call_stage|mic_muted_badge")}
                                        aria-label={_t("desktop|call_stage|mic_muted_badge")}
                                    >
                                        <MicOffIcon />
                                    </span>
                                )}
                                {tile.deafened && (
                                    <span
                                        className={styles.statusIconBadge}
                                        title={_t("desktop|call_stage|deafened_badge")}
                                        aria-label={_t("desktop|call_stage|deafened_badge")}
                                    >
                                        <HeadphonesOffSolidIcon />
                                    </span>
                                )}
                            </div>
                        </div>
                    </>
                )}
            </ParticipantSurface>
        );
    };

    const allScreenShares = snapshot.screenShares;
    const allParticipants = snapshot.participants;
    const watchTogether = snapshot.watchTogetherActive ? snapshot.watchTogether : undefined;
    const effectiveSpotlightId =
        snapshot.spotlightTileId ??
        (watchTogether ? WATCH_TOGETHER_TILE_ID : (allScreenShares.find((s) => s.watching !== false)?.id ?? null));
    const spotlightWatch = !!watchTogether && effectiveSpotlightId === WATCH_TOGETHER_TILE_ID;
    const spotlightShare =
        allScreenShares.find((s) => s.id === effectiveSpotlightId && (s.local || s.watching !== false)) ?? null;
    const spotlightParticipant =
        spotlightShare === null ? (allParticipants.find((p) => p.id === effectiveSpotlightId) ?? null) : null;
    const hasSpotlight =
        snapshot.layoutMode === "spotlight" &&
        (spotlightWatch || spotlightShare !== null || spotlightParticipant !== null);

    const soloChannel =
        snapshot.presentation === "channel" &&
        allParticipants.length === 1 &&
        allScreenShares.length === 0 &&
        !watchTogether;
    const gridCount =
        allScreenShares.length +
        allParticipants.length +
        snapshot.callees.length +
        (soloChannel ? 1 : 0) +
        (watchTogether ? 1 : 0);
    const playerInSpotlight = hasSpotlight && spotlightWatch;
    const participantsOpen = snapshot.participantsOpen ?? true;
    /** A focused tile with other tiles beside it, shown in a strip that can be tucked away. */
    const hasFilmstrip =
        hasSpotlight &&
        allScreenShares.length + allParticipants.length + snapshot.callees.length + (watchTogether ? 1 : 0) > 1;
    /** Where the shared player is shown; the player itself is laid over this tile. */
    const renderWatchTogetherSlot = (): JSX.Element => (
        <div
            key={WATCH_TOGETHER_TILE_ID}
            ref={watchTogetherSlotRef}
            className={styles.tile}
            data-kind="watch_together"
            data-focused={spotlightWatch ? "true" : undefined}
            data-testid="call-tile-watch-together"
        />
    );
    const gridRef = useCallGridLayout(gridCount);

    // In fullscreen the controls get out of the way while the mouse rests, as in a video player.
    const [idle, setIdle] = useState(false);
    useEffect(() => {
        const stageElement = stageRef.current;
        if (!snapshot.isFullscreen || !stageElement) {
            setIdle(false);
            return;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const wake = (): void => {
            setIdle(false);
            clearTimeout(timer);
            timer = setTimeout(() => setIdle(true), FULLSCREEN_IDLE_MS);
        };
        wake();
        stageElement.addEventListener("pointermove", wake);
        stageElement.addEventListener("keydown", wake);
        return () => {
            clearTimeout(timer);
            stageElement.removeEventListener("pointermove", wake);
            stageElement.removeEventListener("keydown", wake);
        };
    }, [snapshot.isFullscreen]);

    // Remote play overlays show on every remote share in the grid, or on the spotlight's share alone, and on none
    // while a lobby, ended or error card takes the stage's place.
    const remotePlayVm = snapshot.remotePlay;
    // Sharing the computer includes its screen share: only one of the two modes shows as on.
    const sharingComputer = snapshot.shareComputer === "on" || snapshot.shareComputer === "starting";
    const sharingScreenOnly = snapshot.sharingScreen && !sharingComputer;
    const tilesShown = !snapshot.fatalError && snapshot.phase !== "ended" && snapshot.phase !== "lobby";
    const shownShares = tilesShown
        ? (hasSpotlight ? (spotlightShare ? [spotlightShare] : []) : allScreenShares)
              .filter((tile) => !tile.local && tile.watching !== false)
              .map((tile) => tile.sharerIdentity ?? tile.userId)
        : [];
    const shownSharesKey = shownShares.join("\n");
    useEffect(() => {
        if (!remotePlayVm || !shownSharesKey) return;
        return remotePlayVm.showShares(shownSharesKey.split("\n"));
    }, [remotePlayVm, shownSharesKey]);
    useEffect(() => {
        if (!remotePlayVm || !popoutWindow) return;
        return remotePlayVm.watchStageWindow(popoutWindow);
    }, [remotePlayVm, popoutWindow]);

    // A playable link pasted while the call is focused goes straight to the shared player.
    const watchTogetherVm = snapshot.watchTogether;
    const canPasteLinks = !!watchTogetherVm && snapshot.connected && snapshot.phase === "in_call";
    useEffect(() => {
        const stageElement = stageRef.current;
        const doc = stageElement?.ownerDocument;
        if (!canPasteLinks || !watchTogetherVm || !doc) return;
        const onPaste = (event: ClipboardEvent): void => {
            const target = event.target as HTMLElement | null;
            const inStage = !!target && (target === doc.body || stageElement.contains(target));
            const editable =
                !!target && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA");
            if (!inStage || editable) return;
            if (watchTogetherVm.addLink(event.clipboardData?.getData("text/plain") ?? "")) event.preventDefault();
        };
        doc.addEventListener("paste", onPaste);
        return () => doc.removeEventListener("paste", onPaste);
    }, [canPasteLinks, watchTogetherVm, popoutWindow]);

    const stage = (
        <div
            ref={stageRef}
            className={styles.stage}
            data-presentation={snapshot.presentation}
            data-audio-only={
                allScreenShares.length === 0 && !allParticipants.some((p) => p.videoEnabled) ? "true" : undefined
            }
            data-mini={snapshot.miniMode ? "true" : undefined}
            data-fullscreen={snapshot.isFullscreen || undefined}
            data-idle={idle || undefined}
            data-phase={snapshot.phase}
            data-hovered-tile={hoveredTileId ?? undefined}
            data-testid="aether-call-stage"
        >
            {snapshot.remotePlay && <RemotePlayRequests vm={snapshot.remotePlay} />}
            {snapshot.remotePlay && <RemotePlayControlBanner vm={snapshot.remotePlay} />}
            {remotePlayVm && <RemotePlayDetachedStatus vm={remotePlayVm} shares={shownShares} />}
            {/* Preserve MatrixAudioRenderer + Ringing audio (validIdentities filtering, multiple rooms, global deafen/output) */}

            {snapshot.phase === "lobby" && !snapshot.fatalError && (
                <div className={styles.lobbyBackdrop} aria-hidden="true" data-testid="call-lobby-backdrop" />
            )}

            {/* Top Header */}
            <header className={styles.header}>
                <div className={styles.headerIdentity}>
                    <div className={styles.headerBadges}>
                        {snapshot.reconnecting && (
                            <span className={styles.statusPill} data-tone="warning" role="status">
                                {_t("desktop|call_stage|reconnecting")}
                            </span>
                        )}
                        {snapshot.keyRotationSuppressed && (
                            <span
                                className={styles.statusPill}
                                data-tone="warning"
                                data-testid="call-key-rotation-suppressed"
                                title={_t("desktop|call_stage|key_rotation_paused_tooltip")}
                            >
                                {_t("desktop|call_stage|key_rotation_paused")}
                            </span>
                        )}
                    </div>
                </div>
            </header>

            {[...allParticipants, ...allScreenShares].some((tile) => tile.unencryptedWarning) && (
                <div className={styles.banner} role="status">
                    <Text size="sm">{_t("desktop|call_stage|unencrypted_media_warning")}</Text>
                </div>
            )}

            {popoutFailed && (
                <div className={styles.banner} role="alert">
                    <Text size="sm">{_t("desktop|call_stage|popout_failed")}</Text>
                </div>
            )}
            {snapshot.deviceError && (
                <div className={styles.banner} role="alert">
                    <Text size="sm">
                        {_t("desktop|call_stage|device_change_error", { message: snapshot.deviceError })}
                    </Text>
                    <button type="button" className={styles.bannerDismiss} onClick={vm.dismissDeviceError}>
                        {_t("desktop|call_stage|dismiss")}
                    </button>
                </div>
            )}
            {snapshot.permissionError && (
                <div className={styles.banner} role="alert">
                    <Text size="sm">
                        {_t("desktop|call_stage|device_permission_error", { message: snapshot.permissionError })}
                    </Text>
                </div>
            )}
            {snapshot.ringing && (
                <div className={styles.callingStatus} role="status">
                    <Text size="sm">
                        {snapshot.ringing === "ringing"
                            ? _t("desktop|call_stage|calling")
                            : snapshot.ringing === "decline"
                              ? _t("desktop|call_stage|call_declined")
                              : _t("desktop|call_stage|no_answer")}
                    </Text>
                </div>
            )}
            {/* Screen Share Error Banner */}
            {snapshot.screenShareError && (
                <div className={styles.banner} role="alert" data-testid="call-screenshare-error-banner">
                    <div className={styles.bannerContent}>
                        <ErrorIcon width={18} height={18} />
                        <Text size="sm">
                            {_t("desktop|call_stage|screenshare_error", { error: snapshot.screenShareError })}
                        </Text>
                    </div>
                    <button type="button" className={styles.bannerDismiss} onClick={vm.dismissScreenShareError}>
                        {_t("desktop|call_stage|dismiss")}
                    </button>
                </div>
            )}

            {/* Main Stage Canvas */}
            <div className={styles.canvas}>
                {snapshot.fatalError ? (
                    <div className={styles.errorCard} role="alert" data-testid="call-fatal-error-card">
                        <ErrorIcon width={36} height={36} />
                        <Text as="h3" size="lg" weight="semibold">
                            {snapshot.fatalError.title || _t("desktop|call_stage|call_error")}
                        </Text>
                        <Text size="sm">{snapshot.fatalError.message}</Text>
                        <div className={styles.errorActionRow}>
                            {snapshot.fatalError.canReconnect && (
                                <button type="button" className={styles.primaryActionBtn} onClick={vm.reconnect}>
                                    {_t("desktop|call_stage|retry")}
                                </button>
                            )}
                            <button type="button" className={styles.headerButton} onClick={vm.leaveCall}>
                                {_t("desktop|call_stage|leave_call")}
                            </button>
                        </div>
                    </div>
                ) : snapshot.phase === "ended" ? (
                    <div className={styles.lobbyCard}>
                        <Text as="h3" size="lg">
                            {_t("desktop|call_stage|call_ended")}
                        </Text>
                        <button type="button" className={styles.primaryActionBtn} onClick={vm.returnToLobby}>
                            {_t("desktop|call_stage|return_to_lobby")}
                        </button>
                    </div>
                ) : snapshot.phase === "lobby" ? (
                    <div className={styles.lobbyCard} data-testid="call-lobby-card">
                        {snapshot.localVideoEnabled && (
                            <div className={styles.lobbyPreviewBox}>
                                {snapshot.lobbyPreviewVideo && snapshot.localVideoEnabled ? (
                                    <AttachedVideo
                                        attachment={snapshot.lobbyPreviewVideo}
                                        mirror={true}
                                        testId="lobby-preview-video"
                                    />
                                ) : (
                                    <div className={styles.avatarFallback}>
                                        <div className={styles.avatarCircle}>
                                            <VolumeOnIcon />
                                        </div>
                                        <Text size="sm">{_t("desktop|call_stage|camera_off")}</Text>
                                    </div>
                                )}
                            </div>
                        )}
                        {!snapshot.localVideoEnabled && snapshot.lobbyParticipants.length > 0 && (
                            <LobbyPreview people={snapshot.lobbyParticipants} />
                        )}
                        {vm.watchStreamOf && !!snapshot.liveStreamers?.length && (
                            <ul className={styles.lobbyLive} data-testid="call-lobby-live">
                                {snapshot.liveStreamers.map((person) => (
                                    <li key={person.userId} className={styles.lobbyLiveRow}>
                                        <span className={styles.lobbyLiveAvatar} aria-hidden="true">
                                            {person.avatarUrl ? (
                                                <img src={person.avatarUrl} alt="" className={styles.avatarImage} />
                                            ) : (
                                                person.initialLetter
                                            )}
                                        </span>
                                        <Text size="sm" weight="semibold" className={styles.lobbyLiveName}>
                                            {person.displayName}
                                        </Text>
                                        <span className={styles.liveBadge}>{_t("desktop|call_stage|live_badge")}</span>
                                        <button
                                            type="button"
                                            className={styles.lobbySecondaryBtn}
                                            aria-label={_t("desktop|call_stage|watch_stream_of", {
                                                name: person.displayName,
                                            })}
                                            data-testid={`lobby-watch-${person.userId}`}
                                            onClick={() => vm.watchStreamOf?.(person.userId)}
                                        >
                                            {_t("desktop|call_stage|watch_stream")}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        <Text as="h3" size="lg" weight="semibold" className={styles.lobbyTitle}>
                            {snapshot.roomName}
                        </Text>
                        <Text size="sm">{lobbySummary(snapshot, _t)}</Text>
                        <div className={styles.lobbyActions}>
                            {snapshot.needsDevicePermissions && (
                                <button
                                    type="button"
                                    className={styles.lobbySecondaryBtn}
                                    onClick={vm.requestDevicePermissions}
                                >
                                    {_t("desktop|call_stage|allow_devices")}
                                </button>
                            )}
                            <button
                                type="button"
                                className={styles.lobbyJoinBtn}
                                data-testid="lobby_joinCall"
                                onClick={vm.joinCall}
                            >
                                {_t("desktop|call_stage|join_voice_call")}
                            </button>
                        </div>
                    </div>
                ) : hasSpotlight ? (
                    <>
                        <div className={styles.spotlightArea}>
                            {spotlightWatch
                                ? renderWatchTogetherSlot()
                                : spotlightShare
                                  ? renderScreenShareTile(spotlightShare, true)
                                  : spotlightParticipant
                                    ? renderParticipantTile(spotlightParticipant, true)
                                    : null}
                        </div>
                        {hasFilmstrip && (
                            <div
                                className={styles.filmstripDock}
                                data-open={participantsOpen || undefined}
                                data-testid="call-filmstrip"
                            >
                                {/* Hidden rather than removed, so cameras and the shared player keep running. */}
                                <div className={styles.filmstripClip} inert={!participantsOpen || undefined}>
                                    <div className={styles.filmstrip}>
                                        {watchTogether && !spotlightWatch && renderWatchTogetherSlot()}
                                        {allScreenShares
                                            .filter(
                                                (s) =>
                                                    spotlightShare !== null ||
                                                    spotlightWatch ||
                                                    s.id !== effectiveSpotlightId,
                                            )
                                            .map((s) => renderScreenShareTile(s, false, true))}
                                        {allParticipants
                                            .filter((p) => p.id !== effectiveSpotlightId)
                                            .map((p) => renderParticipantTile(p, false))}
                                        {snapshot.callees.map((callee) => renderCalleeTile(callee))}
                                    </div>
                                </div>
                            </div>
                        )}
                    </>
                ) : (
                    <div
                        className={styles.grid}
                        ref={gridRef}
                        data-count={gridCount}
                        data-solo-channel={soloChannel ? "true" : undefined}
                    >
                        {watchTogether && renderWatchTogetherSlot()}
                        {allScreenShares.map((s) => renderScreenShareTile(s, false))}
                        {allParticipants.map((p) => renderParticipantTile(p, false))}
                        {snapshot.callees.map((callee) => renderCalleeTile(callee))}
                        {soloChannel && (
                            <div className={styles.inviteTile}>
                                <UserAddSolidIcon width={56} height={56} aria-hidden="true" />
                                <Text size="lg" weight="semibold">
                                    {_t("desktop|call_stage|lobby_empty")}
                                </Text>
                                <button type="button" className={styles.headerButton} onClick={vm.openInviteDialog}>
                                    <UserAddSolidIcon />
                                    {_t("desktop|call_stage|invite_friends_chip")}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {watchTogether && snapshot.phase !== "lobby" && snapshot.phase !== "ended" && !snapshot.fatalError && (
                <WatchTogetherPlayer
                    vm={watchTogether}
                    slotRef={watchTogetherSlotRef}
                    containerRef={stageRef}
                    compact={!playerInSpotlight && hasSpotlight}
                    focused={playerInSpotlight}
                    obscured={snapshot.activeMenu !== null || snapshot.participantMenu !== null}
                    fullscreen={snapshot.isFullscreen}
                    onToggleFullscreen={() => {
                        if (!snapshot.isFullscreen) vm.setSpotlightTileId(WATCH_TOGETHER_TILE_ID);
                        vm.toggleFullscreen(stageRef.current);
                    }}
                    onFocus={() => vm.setSpotlightTileId(WATCH_TOGETHER_TILE_ID)}
                    onOpenQueue={() => vm.setActiveMenu("watch_together")}
                />
            )}

            {snapshot.participantMenu && (
                <VoiceUserMenuView
                    vm={snapshot.participantMenu}
                    position={participantMenuPoint}
                    ownerDocument={stageRef.current?.ownerDocument}
                    onClose={() => vm.setOpenTileMenuId(null)}
                />
            )}

            {/* Bottom Control Bar */}
            {snapshot.phase !== "lobby" && snapshot.phase !== "ended" && (
                <div className={styles.bottomBar}>
                    <div className={styles.leftControls}>
                        <button
                            type="button"
                            className={styles.inviteButton}
                            aria-label={_t("action|invite")}
                            title={_t("action|invite")}
                            onClick={vm.openInviteDialog}
                        >
                            <UserAddSolidIcon />
                        </button>
                    </div>
                    <div className={styles.centerControls}>
                        {/* Microphone control + audio input/output device picker */}
                        <div className={styles.controlPillGroup}>
                            <button
                                type="button"
                                className={styles.controlButton}
                                aria-label={
                                    snapshot.localAudioEnabled
                                        ? _t("desktop|call_stage|mute_microphone")
                                        : _t("desktop|call_stage|unmute_microphone")
                                }
                                aria-pressed={!snapshot.localAudioEnabled}
                                data-muted={!snapshot.localAudioEnabled ? "true" : undefined}
                                data-testid="call-control-mic"
                                onClick={vm.toggleLocalAudio}
                            >
                                <AnimatedDeviceIcon device="microphone" off={!snapshot.localAudioEnabled} />
                            </button>
                            <button
                                ref={micMenuTriggerRef}
                                type="button"
                                className={styles.chevronButton}
                                aria-label={_t("desktop|call_stage|more_microphone_options")}
                                aria-expanded={snapshot.activeMenu === "mic"}
                                data-testid="call-control-mic-menu"
                                onClick={() => vm.setActiveMenu(snapshot.activeMenu === "mic" ? null : "mic")}
                            >
                                <ChevronDownIcon />
                            </button>
                            {snapshot.activeMenu === "mic" && (
                                <StagePopover
                                    anchor={micMenuTriggerRef}
                                    placement="above"
                                    ariaLabel={_t("desktop|call_stage|input_device_title")}
                                    testId="call-audio-devices-popover"
                                    className={styles.menuPopover}
                                    onClose={() => vm.setActiveMenu(null)}
                                >
                                    <p className={styles.menuSectionTitle}>
                                        {_t("desktop|call_stage|input_device_title")}
                                    </p>
                                    <div className={styles.menuList}>
                                        {snapshot.audioInputDevices.map((device) => (
                                            <button
                                                key={device.id}
                                                type="button"
                                                role="menuitemradio"
                                                aria-checked={device.selected}
                                                className={styles.menuItem}
                                                onClick={() => {
                                                    vm.selectAudioInput(device.id);
                                                    vm.setActiveMenu(null);
                                                }}
                                            >
                                                <span>{device.label}</span>
                                                {device.selected && <span>✓</span>}
                                            </button>
                                        ))}
                                    </div>
                                    {snapshot.audioOutputDevices.length > 0 && (
                                        <>
                                            <p className={styles.menuSectionTitle}>
                                                {_t("desktop|call_stage|output_device_title")}
                                            </p>
                                            <div className={styles.menuList}>
                                                {snapshot.audioOutputDevices.map((device) => (
                                                    <button
                                                        key={device.id}
                                                        type="button"
                                                        role="menuitemradio"
                                                        aria-checked={device.selected}
                                                        className={styles.menuItem}
                                                        onClick={() => {
                                                            vm.selectAudioOutput(device.id);
                                                            vm.setActiveMenu(null);
                                                        }}
                                                    >
                                                        <span>{device.label}</span>
                                                        {device.selected && <span>✓</span>}
                                                    </button>
                                                ))}
                                            </div>
                                        </>
                                    )}
                                </StagePopover>
                            )}
                        </div>

                        {/* Camera control + device picker */}
                        <div className={styles.controlPillGroup}>
                            <button
                                type="button"
                                className={styles.controlButton}
                                aria-label={
                                    snapshot.localVideoEnabled
                                        ? _t("desktop|call_stage|turn_off_camera")
                                        : _t("desktop|call_stage|turn_on_camera")
                                }
                                aria-pressed={snapshot.localVideoEnabled}
                                data-active={snapshot.localVideoEnabled ? "true" : undefined}
                                data-testid="call-control-camera"
                                onClick={vm.toggleLocalVideo}
                            >
                                <AnimatedDeviceIcon device="camera" off={!snapshot.localVideoEnabled} />
                            </button>
                            <button
                                ref={cameraMenuTriggerRef}
                                type="button"
                                className={styles.chevronButton}
                                aria-label={_t("desktop|call_stage|more_camera_options")}
                                aria-expanded={snapshot.activeMenu === "camera"}
                                data-testid="call-control-camera-menu"
                                onClick={() => vm.setActiveMenu(snapshot.activeMenu === "camera" ? null : "camera")}
                            >
                                <ChevronDownIcon />
                            </button>
                            {snapshot.activeMenu === "camera" && (
                                <StagePopover
                                    anchor={cameraMenuTriggerRef}
                                    placement="above"
                                    ariaLabel={_t("desktop|call_stage|camera_devices_title")}
                                    testId="call-camera-devices-popover"
                                    className={styles.menuPopover}
                                    onClose={() => vm.setActiveMenu(null)}
                                >
                                    <p className={styles.menuSectionTitle}>
                                        {_t("desktop|call_stage|camera_devices_title")}
                                    </p>
                                    <div className={styles.menuList}>
                                        {snapshot.videoInputDevices.length === 0 ? (
                                            <Text size="xs">{_t("desktop|call_stage|no_camera_found")}</Text>
                                        ) : (
                                            snapshot.videoInputDevices.map((device) => (
                                                <button
                                                    key={device.id}
                                                    type="button"
                                                    role="menuitemradio"
                                                    aria-checked={device.selected}
                                                    className={styles.menuItem}
                                                    onClick={() => {
                                                        vm.selectVideoInput(device.id);
                                                        vm.setActiveMenu(null);
                                                    }}
                                                >
                                                    <span>{device.label}</span>
                                                    {device.selected && <span>✓</span>}
                                                </button>
                                            ))
                                        )}
                                    </div>
                                </StagePopover>
                            )}
                        </div>

                        {/* Screen Share control + quality/audio settings */}
                        {snapshot.canShareScreen && (
                            <div className={styles.controlPillGroup}>
                                <button
                                    type="button"
                                    className={styles.controlButton}
                                    aria-label={
                                        sharingComputer
                                            ? _t("desktop|call_stage|share_screen_only")
                                            : snapshot.sharingScreen
                                              ? _t("desktop|call_stage|stop_sharing")
                                              : _t("desktop|call_stage|share_your_screen")
                                    }
                                    title={
                                        sharingComputer ? _t("desktop|call_stage|share_screen_only_hint") : undefined
                                    }
                                    aria-pressed={sharingScreenOnly}
                                    data-active={sharingScreenOnly ? "true" : undefined}
                                    data-labelled={sharingScreenOnly ? "true" : undefined}
                                    data-testid="call-control-screenshare"
                                    onClick={sharingComputer ? vm.shareScreenOnly : vm.toggleScreenShare}
                                >
                                    <ScreenShareIcon />
                                    {sharingScreenOnly && (
                                        <span className={styles.controlLabel} aria-hidden="true">
                                            {_t("desktop|call_stage|sharing_screen")}
                                        </span>
                                    )}
                                </button>
                                <button
                                    ref={screenShareMenuTriggerRef}
                                    type="button"
                                    className={styles.chevronButton}
                                    aria-label={_t("desktop|call_stage|stream_quality_settings")}
                                    aria-expanded={snapshot.activeMenu === "screenshare"}
                                    data-testid="call-control-screenshare-menu"
                                    onClick={() =>
                                        vm.setActiveMenu(snapshot.activeMenu === "screenshare" ? null : "screenshare")
                                    }
                                >
                                    <ChevronDownIcon />
                                </button>
                                {snapshot.activeMenu === "screenshare" && (
                                    <StagePopover
                                        anchor={screenShareMenuTriggerRef}
                                        placement="above"
                                        ariaLabel={_t("desktop|call_stage|stream_quality_settings")}
                                        testId="call-screenshare-quality-popover"
                                        className={styles.menuPopover}
                                        onClose={() => vm.setActiveMenu(null)}
                                    >
                                        <p className={styles.menuSectionTitle}>
                                            {_t("desktop|call_stage|resolution_label")}
                                        </p>
                                        <div className={styles.pillSelector}>
                                            {resolutionOptions.map((opt) => {
                                                const disabled =
                                                    opt.value !== null &&
                                                    snapshot.screenSharePolicyLimits.maxResolutionHeight !== null &&
                                                    opt.value > snapshot.screenSharePolicyLimits.maxResolutionHeight;
                                                return (
                                                    <button
                                                        key={opt.key}
                                                        type="button"
                                                        className={styles.pillOption}
                                                        disabled={disabled}
                                                        aria-pressed={
                                                            snapshot.screenShareQuality.resolutionHeight === opt.value
                                                        }
                                                        data-testid={`screenshare-res-${opt.key}`}
                                                        onClick={() =>
                                                            vm.updateScreenShareQuality({ resolutionHeight: opt.value })
                                                        }
                                                    >
                                                        {opt.label}
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        <p className={styles.menuSectionTitle}>
                                            {_t("desktop|call_stage|frame_rate_label")}
                                        </p>
                                        <div className={styles.pillSelector}>
                                            {frameRateOptions.map((fps) => {
                                                const disabled =
                                                    snapshot.screenSharePolicyLimits.maxFrameRate !== null &&
                                                    fps > snapshot.screenSharePolicyLimits.maxFrameRate;
                                                return (
                                                    <button
                                                        key={fps}
                                                        type="button"
                                                        className={styles.pillOption}
                                                        disabled={disabled}
                                                        aria-pressed={snapshot.screenShareQuality.frameRate === fps}
                                                        data-testid={`screenshare-fps-${fps}`}
                                                        onClick={() => vm.updateScreenShareQuality({ frameRate: fps })}
                                                    >
                                                        {fps} FPS
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        <p className={styles.menuSectionTitle}>
                                            {_t("desktop|call_stage|max_bandwidth_label")}
                                        </p>
                                        <div className={styles.pillSelector}>
                                            {bitrateOptions.map((opt) => {
                                                const disabled =
                                                    opt.value !== null &&
                                                    snapshot.screenSharePolicyLimits.maxBitrate !== null &&
                                                    opt.value > snapshot.screenSharePolicyLimits.maxBitrate;
                                                return (
                                                    <button
                                                        key={opt.key}
                                                        type="button"
                                                        className={styles.pillOption}
                                                        disabled={disabled}
                                                        aria-pressed={
                                                            snapshot.screenShareQuality.maxBitrate === opt.value
                                                        }
                                                        data-testid={`screenshare-bitrate-${opt.key}`}
                                                        onClick={() =>
                                                            vm.updateScreenShareQuality({ maxBitrate: opt.value })
                                                        }
                                                    >
                                                        {opt.label}
                                                    </button>
                                                );
                                            })}
                                        </div>

                                        <label className={styles.checkboxRow}>
                                            <span>{_t("desktop|call_stage|share_system_audio")}</span>
                                            <input
                                                type="checkbox"
                                                disabled={!snapshot.canShareSystemAudio}
                                                checked={
                                                    snapshot.canShareSystemAudio &&
                                                    snapshot.screenShareQuality.includeSystemAudio
                                                }
                                                data-testid="screenshare-system-audio-toggle"
                                                onChange={(e) =>
                                                    vm.updateScreenShareQuality({
                                                        includeSystemAudio: e.target.checked,
                                                    })
                                                }
                                            />
                                        </label>

                                        {!snapshot.canShareSystemAudio && (
                                            <Text size="xs">{_t("desktop|call_stage|video_only_capture")}</Text>
                                        )}
                                        <button
                                            type="button"
                                            className={styles.primaryActionBtn}
                                            data-testid="screenshare-menu-action-btn"
                                            onClick={() => {
                                                vm.setActiveMenu(null);
                                                if (snapshot.sharingScreen) {
                                                    vm.toggleScreenShare();
                                                } else {
                                                    vm.startScreenShareWithQuality(snapshot.screenShareQuality);
                                                }
                                            }}
                                        >
                                            {snapshot.sharingScreen
                                                ? _t("desktop|call_stage|stop_stream_btn")
                                                : _t("desktop|call_stage|start_stream_btn")}
                                        </button>
                                    </StagePopover>
                                )}
                            </div>
                        )}

                        {/* Sharing the computer: like sharing the screen, but people in the call can join in */}
                        {snapshot.canShareScreen &&
                            snapshot.shareComputer &&
                            snapshot.shareComputer !== "unavailable" &&
                            vm.shareComputer &&
                            vm.stopSharingComputer && (
                                <div className={styles.controlPillGroup}>
                                    <button
                                        type="button"
                                        className={styles.controlButton}
                                        aria-label={
                                            sharingComputer
                                                ? _t("desktop|remote_play|stop_sharing_computer")
                                                : _t("desktop|remote_play|let_others_play")
                                        }
                                        title={
                                            sharingComputer
                                                ? undefined
                                                : `${_t("desktop|remote_play|let_others_play")}: ${_t("desktop|remote_play|share_computer_hint")}`
                                        }
                                        aria-pressed={sharingComputer}
                                        aria-busy={snapshot.shareComputer === "starting" || undefined}
                                        data-active={sharingComputer ? "true" : undefined}
                                        data-labelled={sharingComputer ? "true" : undefined}
                                        data-testid="call-control-share-computer"
                                        onClick={sharingComputer ? vm.stopSharingComputer : vm.shareComputer}
                                    >
                                        <ShareComputerIcon />
                                        {sharingComputer && (
                                            <span className={styles.controlLabel} aria-hidden="true">
                                                {_t("desktop|call_stage|sharing_computer")}
                                            </span>
                                        )}
                                    </button>
                                </div>
                            )}

                        {snapshot.phase === "in_call" && (
                            <div className={styles.controlPillGroup}>
                                <button
                                    ref={reactionsMenuTriggerRef}
                                    type="button"
                                    className={styles.controlButton}
                                    aria-label={_t("desktop|call_stage|reactions")}
                                    aria-expanded={snapshot.activeMenu === "reactions"}
                                    onClick={() =>
                                        vm.setActiveMenu(snapshot.activeMenu === "reactions" ? null : "reactions")
                                    }
                                >
                                    <ReactionIcon />
                                </button>
                                {snapshot.soundboard && snapshot.connected && (
                                    <>
                                        <button
                                            ref={soundboardTriggerRef}
                                            type="button"
                                            className={styles.controlButton}
                                            aria-label={_t("desktop|soundboard|title")}
                                            aria-haspopup="dialog"
                                            aria-expanded={snapshot.activeMenu === "soundboard"}
                                            onClick={() =>
                                                vm.setActiveMenu(
                                                    snapshot.activeMenu === "soundboard" ? null : "soundboard",
                                                )
                                            }
                                        >
                                            <SoundboardIcon aria-hidden="true" />
                                        </button>
                                        {snapshot.activeMenu === "soundboard" && (
                                            <VoicePopover
                                                contentOnly
                                                anchor={soundboardTriggerRef}
                                                title={_t("desktop|soundboard|title")}
                                                onClose={closeSoundboard}
                                            >
                                                <SoundboardView vm={snapshot.soundboard} />
                                            </VoicePopover>
                                        )}
                                    </>
                                )}
                                {snapshot.watchTogether && snapshot.connected && (
                                    <>
                                        <button
                                            ref={watchTogetherTriggerRef}
                                            type="button"
                                            className={styles.controlButton}
                                            aria-label={_t("desktop|watch_together|title")}
                                            title={_t("desktop|watch_together|title")}
                                            aria-haspopup="dialog"
                                            aria-expanded={snapshot.activeMenu === "watch_together"}
                                            data-active={snapshot.watchTogetherActive || undefined}
                                            data-testid="call-control-watch-together"
                                            onClick={() =>
                                                vm.setActiveMenu(
                                                    snapshot.activeMenu === "watch_together" ? null : "watch_together",
                                                )
                                            }
                                        >
                                            <WatchTogetherIcon aria-hidden="true" />
                                        </button>
                                        {snapshot.activeMenu === "watch_together" && (
                                            <VoicePopover
                                                contentOnly
                                                anchor={watchTogetherTriggerRef}
                                                title={_t("desktop|watch_together|title")}
                                                onClose={closeSoundboard}
                                            >
                                                <WatchTogetherPanel vm={snapshot.watchTogether} />
                                            </VoicePopover>
                                        )}
                                    </>
                                )}
                                {snapshot.activeMenu === "reactions" && (
                                    <StagePopover
                                        anchor={reactionsMenuTriggerRef}
                                        placement="above"
                                        className={styles.menuPopover}
                                        ariaLabel={_t("desktop|call_stage|reactions")}
                                        onClose={() => vm.setActiveMenu(null)}
                                    >
                                        <button
                                            type="button"
                                            className={styles.menuItem}
                                            onClick={vm.toggleRaisedHand}
                                            aria-pressed={snapshot.localHandRaised}
                                        >
                                            <RaisedHandSolidIcon />
                                            {snapshot.localHandRaised
                                                ? _t("desktop|call_stage|lower_hand")
                                                : _t("desktop|call_stage|raise_hand")}
                                        </button>
                                        {snapshot.supportsReactions && (
                                            <div className={styles.pillSelector}>
                                                {["👍", "🎉", "❤️"].map((emoji) => (
                                                    <button
                                                        key={emoji}
                                                        type="button"
                                                        className={styles.controlButton}
                                                        aria-label={_t("desktop|call_stage|send_reaction", { emoji })}
                                                        onClick={() => {
                                                            vm.sendReaction(emoji);
                                                            vm.setActiveMenu(null);
                                                        }}
                                                    >
                                                        {emoji}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </StagePopover>
                                )}
                            </div>
                        )}
                        {/* Disconnect button */}
                        <button
                            type="button"
                            className={styles.controlButton}
                            data-danger="true"
                            aria-label={_t("desktop|call_stage|disconnect")}
                            data-testid="incall_leave"
                            onClick={vm.leaveCall}
                        >
                            <HangUpIcon />
                        </button>
                    </div>

                    {/* Bottom-right floating/fullscreen controls */}
                    <div className={styles.rightControls}>
                        {hasFilmstrip && (
                            <button
                                type="button"
                                className={styles.utilityButton}
                                aria-label={
                                    participantsOpen
                                        ? _t("desktop|call_stage|hide_members")
                                        : _t("desktop|call_stage|show_members")
                                }
                                title={
                                    participantsOpen
                                        ? _t("desktop|call_stage|hide_members")
                                        : _t("desktop|call_stage|show_members")
                                }
                                aria-pressed={!participantsOpen}
                                data-testid="call-toggle-members"
                                onClick={() => vm.setParticipantsOpen?.(!participantsOpen)}
                            >
                                <ChevronDownIcon
                                    aria-hidden="true"
                                    style={participantsOpen ? undefined : { transform: "rotate(180deg)" }}
                                />
                            </button>
                        )}
                        {(allScreenShares.length > 0 || effectiveSpotlightId !== null) && (
                            <button
                                type="button"
                                className={styles.utilityButton}
                                aria-label={
                                    snapshot.layoutMode === "spotlight"
                                        ? _t("desktop|call_stage|grid_view")
                                        : _t("desktop|call_stage|focus_view")
                                }
                                title={
                                    snapshot.layoutMode === "spotlight"
                                        ? _t("desktop|call_stage|grid_view")
                                        : _t("desktop|call_stage|focus_view")
                                }
                                onClick={() =>
                                    vm.setLayoutMode(snapshot.layoutMode === "spotlight" ? "grid" : "spotlight")
                                }
                            >
                                {snapshot.layoutMode === "spotlight" ? <GridIcon /> : <SpotlightViewIcon />}
                            </button>
                        )}
                        {canPopout && !popoutWindow && (
                            <button
                                type="button"
                                className={styles.utilityButton}
                                aria-label={_t("desktop|call_stage|popout_call")}
                                title={_t("desktop|call_stage|popout_call")}
                                onClick={() => void openPopout(stageRef.current)}
                            >
                                <PopOutIcon />
                            </button>
                        )}
                        <button
                            type="button"
                            className={styles.utilityButton}
                            aria-label={
                                snapshot.isFullscreen
                                    ? _t("desktop|call_stage|exit_fullscreen")
                                    : _t("desktop|call_stage|fullscreen")
                            }
                            title={
                                snapshot.isFullscreen
                                    ? _t("desktop|call_stage|exit_fullscreen")
                                    : _t("desktop|call_stage|fullscreen")
                            }
                            onClick={() => vm.toggleFullscreen(stageRef.current)}
                        >
                            {snapshot.isFullscreen ? <CollapseIcon /> : <ExpandIcon />}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
    return (
        <>
            {vm.renderAudioElement()}
            {popoutWindow ? createPortal(stage, popoutWindow.document.body) : stage}
        </>
    );
}
