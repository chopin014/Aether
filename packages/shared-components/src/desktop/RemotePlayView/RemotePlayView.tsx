import React, { type JSX, useEffect, useId, useRef, useState } from "react";
import { Text } from "@vector-im/compound-web";
import type { RemotePlayCursor, RemotePlayPadType, RemotePlayPermission, RemotePlayPermissions } from "shared-types";
import { ChevronDownIcon, CloseIcon, InfoIcon, KeyboardIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { ShareComputerIcon } from "../LiveIcons";
import { GamepadIcon } from "./GamepadIcon";
import { RemotePlayGame } from "./RemotePlayGame";
import { directSummary, linkLabel } from "./RemotePlayStats";
import { ClipboardNotice, permissionLabels } from "./RemotePlayPermissions";
import styles from "./RemotePlayView.module.css";

/** The key that takes back control of the host's computer from anywhere, as people read it. */
const STOP_KEY = "Ctrl+Alt+Shift+Esc";

/** How far the host can trust that the device asking is who it says. */
export type RemotePlayTrust = "verified" | "signed" | "unverified";

/** Why this device cannot let others play. */
export type RemotePlayUnavailableReason =
    | "not_desktop"
    | "unsupported_os"
    | "missing_driver"
    | "no_permission"
    | "helper_failed";

/** Problems the person may fix while the call goes on, such as access to virtual controllers: they can try again. */
const RETRYABLE: ReadonlySet<RemotePlayUnavailableReason> = new Set(["no_permission", "helper_failed"]);

/** Someone shown in the remote play interface. */
export interface RemotePlayPerson {
    readonly userId: string;
    readonly displayName: string;
    readonly avatarUrl?: string;
    readonly initialLetter: string;
}

/**
 * Why the host cannot give a request control of their keyboard and mouse: the device is not verified, someone else has
 * control, or this computer cannot give control.
 */
export type RemotePlayControlBlock = "unverified" | "taken" | "unavailable";

/** Someone asking the host to play. */
export interface RemotePlayRequestEntry extends RemotePlayPerson {
    readonly id: string;
    readonly trust: RemotePlayTrust;
    /** Whether they ask to use the host's keyboard and mouse too. */
    readonly control: boolean;
    /** Why control cannot be given, for a request asking for it; null when it can. */
    readonly controlBlocked: RemotePlayControlBlock | null;
    /** Whether the host is answering the desktop app's own question about giving control. */
    readonly confirming: boolean;
}

/** Someone playing on the host's game. */
export interface RemotePlayPlayerEntry extends RemotePlayPerson {
    readonly grantId: string;
    /** Player number, from 2; the host is player 1. */
    readonly seat: number;
    /** Waiting for their controller to be at rest, playing, or idle. */
    readonly phase: "waiting" | "active" | "idle";
    /** Whether they have any access to the host's keyboard or mouse. */
    readonly control: boolean;
    /** How the game goes straight to them, with these figures; null while it goes through the call. */
    readonly direct: RemotePlayDirect | null;
    readonly permissions?: RemotePlayPermissions;
    readonly canChangeControl?: boolean;
    readonly canShareClipboard?: boolean;
}

/**
 * Setting up the virtual controller driver on Windows: ready to install, installing, installed but needing a restart,
 * or failed.
 */
export type RemotePlayDriverState = "ready" | "installing" | "restart" | "failed";

/** The host's side, while they share their screen. */
export type RemotePlayHostState =
    | {
          readonly kind: "off";
          /** Why it cannot be turned on, or null. */
          readonly unavailable: RemotePlayUnavailableReason | null;
          /** Whether the virtual controllers are being set up. */
          readonly starting: boolean;
          /** Where the app can install the missing driver itself, how that is going; null otherwise. */
          readonly driver: RemotePlayDriverState | null;
      }
    | {
          readonly kind: "on";
          /** Whether new requests are taken. */
          readonly open: boolean;
          /** Whether every player's input is paused. */
          readonly paused: boolean;
          /** Seats, counting the host's. */
          readonly seats: number;
          readonly players: readonly RemotePlayPlayerEntry[];
          /** How the game goes straight to players. */
          readonly stream: RemotePlayStreamSettings;
          /** The codecs this computer can send the game in, most preferred first. */
          readonly codecs: readonly string[];
          /** Someone the host just took control back from, by name, until the message goes away. */
          readonly tookBackFrom: string | null;
      };

/** Why a guest is not playing any more. */
export type RemotePlayEndReason =
    | "declined"
    | "full"
    | "closed"
    | "unsupported"
    | "removed"
    | "stopped"
    | "left"
    | "lost"
    | "timeout"
    | "unreachable"
    | "host_left"
    | "reclaimed";

/** A guest's view of one sharer's game. */
export type RemotePlayGuestState =
    | {
          readonly kind: "offer";
          readonly open: boolean;
          readonly full: boolean;
          /** Whether a controller this app can read is connected. */
          readonly hasController: boolean;
          /** Whether this device is already asking to play, or playing, another game, so it cannot ask this one. */
          readonly busy: boolean;
          /** Whether the sharer can give someone their keyboard and mouse now. */
          readonly control: boolean;
          /**
           * Whether this device is one its owner has not verified, so the sharer cannot give it their keyboard and
           * mouse, only a controller seat.
           */
          readonly controlNeedsVerifiedDevice?: boolean;
      }
    | { readonly kind: "requesting"; readonly hostName: string; readonly control: boolean }
    | {
          readonly kind: "playing";
          /** The sharer's name, for when their share is not on screen. */
          readonly hostName: string;
          readonly seat: number;
          /** Starting: no answer from the host yet. Waiting: the host waits for the controller to be at rest. */
          readonly status: "starting" | "waiting" | "applying" | "paused";
          readonly roundTripMs: number | null;
          readonly controllerConnected: boolean;
          /** The host has not answered for a while. */
          readonly stalled: boolean;
          /** This device's call connection dropped; the game goes on once it is back. */
          readonly reconnecting: boolean;
          /** Whether the sharer gave this device their keyboard and mouse. */
          readonly control: boolean;
          /** Whether this device's keyboard and mouse go to the sharer right now. */
          readonly captured: boolean;
          readonly permissions?: RemotePlayPermissions;
          readonly clipboardEnabled?: boolean;
          readonly canShareClipboard?: boolean;
          /** The host cursor, when the desktop helper supports reporting it. */
          readonly cursor?: RemotePlayCursor;
          /**
           * The game comes straight from the sharer's computer, with these figures, and shows in the picture that
           * {@link RemotePlayViewActions.attachPicture} gets; null while it comes through the call.
           */
          readonly direct: RemotePlayDirect | null;
      }
    | { readonly kind: "ended"; readonly hostName: string; readonly reason: RemotePlayEndReason };

/** How the host sends the game straight to players. */
export interface RemotePlayStreamSettings {
    /** Frames a second, as far as the screen capture gives them. */
    readonly frameRate: number;
    /** The tallest picture to send; null sends it at the size shared. */
    readonly maxHeight: number | null;
    /** The bitrate ceiling in kilobits a second; null fits it to the picture. */
    readonly maxKbps: number | null;
    /** The codec to try first, such as "H264"; null picks automatically. */
    readonly codec: string | null;
}

/** The frame rates the host can pick. */
export const REMOTE_PLAY_FRAME_RATES: readonly number[] = [30, 60, 120, 144];
/** The picture heights the host can limit the game to; null is the size shared. */
export const REMOTE_PLAY_HEIGHTS: readonly (number | null)[] = [null, 1440, 1080, 720];
/** The bitrate ceilings the host can pick, in kilobits a second; null is automatic. */
export const REMOTE_PLAY_BITRATES: readonly (number | null)[] = [null, 10_000, 20_000, 30_000, 50_000, 80_000];

/** A direct game connection's figures, as either end sees them; each null until known or where it does not apply. */
export interface RemotePlayDirect {
    /** Frames sent, or shown, each second. */
    readonly fps: number | null;
    /** The network round trip between the two computers, in milliseconds. */
    readonly rttMs: number | null;
    /** The picture's bitrate, in kilobits a second. */
    readonly kbps: number | null;
    /** The codec, such as "H264". */
    readonly codec: string | null;
    /** The picture's size. */
    readonly width: number | null;
    readonly height: number | null;
    /** The player's end: average time to decode a frame, in milliseconds. */
    readonly decodeMs: number | null;
    /** The host's end: average time to encode a frame, in milliseconds. */
    readonly encodeMs: number | null;
    /** Picture packets lost on the way over the last second, in percent. */
    readonly lossPercent: number | null;
    /** The player's end: how long frames waited to be shown, in milliseconds. */
    readonly bufferMs: number | null;
    /** Whether it goes through a relay server rather than straight between the two computers. */
    readonly relayed: boolean | null;
    /** The host's end: what holds the picture's quality back, if anything. */
    readonly limitedBy: "bandwidth" | "cpu" | null;
}

/** A short notice about the most recent clipboard delivery or refusal. */
export interface RemotePlayClipboardNotice {
    readonly side: "host" | "guest";
    readonly kind: "received" | "too_large";
}

/**
 * Sharing this computer so people in the call can play and use it: not possible here, off, starting (the screen
 * share or the virtual controllers are being set up), or on.
 */
export type RemotePlayShareComputerState = "unavailable" | "off" | "starting" | "on";

export interface RemotePlayViewSnapshot {
    readonly clipboardNotice?: RemotePlayClipboardNotice | null;
    /** Whether this computer is shared for people in the call to play and use, as the call controls show it. */
    readonly shareComputer: RemotePlayShareComputerState;
    /**
     * Whether this device's screen shares let people in the call ask to play and use the computer: the person's choice,
     * or by default whether the call is small enough. Absent outside the desktop app.
     */
    readonly letOthersPlay?: boolean;
    /** The host's controls; null unless this device shares its screen. */
    readonly host: RemotePlayHostState | null;
    /** Requests waiting for the host's answer, oldest first. */
    readonly requests: readonly RemotePlayRequestEntry[];
    /** This device's state with each screen share offering to let people play, by the sharer's media identity. */
    readonly guests: Readonly<Record<string, RemotePlayGuestState>>;
    /** Which voice members show over a game session. */
    readonly voiceOverlay: RemotePlayVoiceOverlay;
    /** Whether a game played here shows its connection's figures over it. */
    readonly statsOverlay: boolean;
    /** The controller the guest wants the host's game to see. */
    readonly padType: RemotePlayPadType;
}

/** Who shows over a game session: nobody, everyone in the call, or only people talking. */
export type RemotePlayVoiceOverlay = "off" | "always" | "speaking";

export interface RemotePlayViewActions {
    /** Lets others ask to play on the shared screen. */
    startHosting(): void;
    /**
     * Chooses whether screen shares from this device let others play, from now on: a share that is on starts or stops
     * taking players at once.
     */
    setLetOthersPlay?(on: boolean): void;
    /** Installs the missing virtual controller driver, then lets others play. */
    installDriver(): void;
    /** Removes every player and stops taking requests. */
    stopHosting(): void;
    setOpen(open: boolean): void;
    setPaused(paused: boolean): void;
    /** Lets a request's device play; with `control`, use the keyboard and mouse too, once the host confirms. */
    allow(requestId: string, control?: boolean): void;
    decline(requestId: string): void;
    removePlayer(grantId: string): void;
    /** Changes a single permission on an existing seat. */
    setPlayerPermission(grantId: string, permission: RemotePlayPermission, enabled: boolean): void;
    /** Lets the guest share this device's clipboard. */
    setClipboardEnabled(enabled: boolean): void;
    /** Takes back keyboard and mouse access. */
    takeBackControl(): void;
    /** Asks the device behind a screen share to play. */
    requestToPlay(share: string): void;
    /** Remembers the controller type used for future requests from this device. */
    setPadType(padType: RemotePlayPadType): void;
    /** Asks the device behind a screen share to play and use its keyboard and mouse. */
    requestControl(share: string): void;
    /** The game's view has this device's keyboard and mouse, or let go of them. */
    setControlCaptured(captured: boolean): void;
    /** A key, by its `KeyboardEvent.code`, went down or up while captured. */
    controlKey(code: string, down: boolean): void;
    /** A mouse button, by its `MouseEvent.button`, went down or up while captured. */
    controlButton(button: number, down: boolean): void;
    /** The mouse moved while captured, by its `movementX` and `movementY`. */
    controlMove(dx: number, dy: number): void;
    /** Updates the pointer in unsigned 16-bit picture coordinates, or clears it outside the picture. */
    controlPoint(point: { x: number; y: number } | undefined): void;
    /** The wheel turned while captured, as a `WheelEvent` reports it. */
    controlWheel(deltaX: number, deltaY: number, deltaMode: number): void;
    setVoiceOverlay(overlay: RemotePlayVoiceOverlay): void;
    /** Shows or hides the connection's figures over a game played here. */
    toggleStatsOverlay(): void;
    /** Changes how the game is sent straight to players; remembered for next time. */
    setStreamSettings(change: Partial<RemotePlayStreamSettings>): void;
    /** Shows the game coming straight from the sharer in this video element, or stops with null. */
    attachPicture(video: HTMLVideoElement | null): void;
    /**
     * Says the stage is shown in another window too, such as a popped-out stage, until the returned function is
     * called. Controllers keep playing while that window has focus.
     */
    watchStageWindow(stageWindow: Window): () => void;
    cancelRequest(): void;
    leaveGame(): void;
    dismiss(share: string): void;
}

export type RemotePlayViewModel = ViewModel<RemotePlayViewSnapshot, RemotePlayViewActions>;

function Avatar({ person, size = 32 }: { person: RemotePlayPerson; size?: number }): JSX.Element {
    return (
        <span className={styles.avatar} style={{ width: size, height: size }} aria-hidden="true">
            {person.avatarUrl ? <img src={person.avatarUrl} alt="" /> : person.initialLetter}
        </span>
    );
}

function controlBlockText(_t: Translate, block: RemotePlayControlBlock, name: string): string {
    switch (block) {
        case "unverified":
            return _t("desktop|remote_play|control_blocked_unverified", { name });
        case "taken":
            return _t("desktop|remote_play|control_blocked_taken", { name });
        case "unavailable":
            return _t("desktop|remote_play|control_blocked_unavailable", { name });
    }
}

type Translate = ReturnType<typeof useI18n>["translate"];

/**
 * The screen share this device is joining, playing on, or has just stopped playing on, by media identity: the share its
 * game session belongs to. Null while it only watches.
 */
export function remotePlaySessionShare(snapshot: RemotePlayViewSnapshot): string | null {
    return Object.entries(snapshot.guests).find(([, state]) => state.kind !== "offer")?.[0] ?? null;
}

/** One request's card: who asks, what for, and the host's answers. */
function RequestCard({
    vm,
    request,
    nextSeat,
}: {
    vm: RemotePlayViewModel;
    request: RemotePlayRequestEntry;
    nextSeat: number | null;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const titleId = useId();
    const detailId = useId();
    const name = request.displayName;
    const canControl = request.control && request.controlBlocked === null;
    let detail: string;
    if (request.control) detail = _t("desktop|remote_play|request_control_detail", { name });
    else if (nextSeat) detail = _t("desktop|remote_play|request_detail_seat", { seat: nextSeat });
    else detail = _t("desktop|remote_play|request_detail");
    return (
        <div
            className={styles.requestCard}
            data-control={canControl || undefined}
            role="alertdialog"
            aria-labelledby={titleId}
            aria-describedby={detailId}
            data-testid="remote-play-request"
        >
            <div className={styles.requestHeader}>
                <Avatar person={request} size={40} />
                <div className={styles.requestText}>
                    <Text size="md" weight="semibold" id={titleId}>
                        {request.control
                            ? _t("desktop|remote_play|request_control_title", { name })
                            : _t("desktop|remote_play|request_title", { name })}
                    </Text>
                    <Text size="sm" className={styles.muted} id={detailId}>
                        {detail}
                    </Text>
                </div>
            </div>
            {request.trust === "unverified" && (
                <div className={styles.trustNote} role="note">
                    <InfoIcon width={16} height={16} aria-hidden="true" />
                    <Text size="xs">{_t("desktop|remote_play|unverified_warning", { name })}</Text>
                </div>
            )}
            {canControl && (
                <div className={styles.controlWarning} role="note">
                    <KeyboardIcon width={16} height={16} aria-hidden="true" />
                    <Text size="sm">{_t("desktop|remote_play|request_control_warning", { stopKey: STOP_KEY })}</Text>
                </div>
            )}
            {request.control && request.controlBlocked && (
                <Text size="sm" className={styles.blockedNote} role="note">
                    {controlBlockText(_t, request.controlBlocked, name)}
                </Text>
            )}
            {request.confirming ? (
                <div className={styles.confirming} role="status">
                    <span className={styles.spinner} aria-hidden="true" />
                    <Text size="sm">{_t("desktop|remote_play|request_confirming")}</Text>
                </div>
            ) : (
                <div className={styles.requestActions}>
                    <button type="button" className={styles.secondaryButton} onClick={() => vm.decline(request.id)}>
                        {_t("desktop|remote_play|decline")}
                    </button>
                    <button
                        type="button"
                        className={canControl ? styles.secondaryButton : styles.primaryButton}
                        onClick={() => vm.allow(request.id, false)}
                        data-testid="remote-play-allow"
                    >
                        {!canControl && <GamepadIcon width={16} height={16} aria-hidden="true" />}
                        {canControl ? _t("desktop|remote_play|allow_controller_only") : _t("desktop|remote_play|allow")}
                    </button>
                    {canControl && (
                        <button
                            type="button"
                            className={styles.dangerButton}
                            onClick={() => vm.allow(request.id, true)}
                            data-testid="remote-play-allow-control"
                        >
                            <KeyboardIcon width={16} height={16} aria-hidden="true" />
                            {_t("desktop|remote_play|allow_control")}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}

/**
 * The host's answer cards: each request to play waits here until the host allows or declines it. Shown over the call
 * stage, in front of everything else, since nobody plays without the host's answer.
 */
export function RemotePlayRequests({ vm }: { vm: RemotePlayViewModel }): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { requests, host } = useViewModel(vm);
    if (requests.length === 0) return null;
    const nextSeat = host?.kind === "on" ? freeSeat(host) : null;
    return (
        <section className={styles.requests} aria-label={_t("desktop|remote_play|requests_label")}>
            {requests.map((request) => (
                <RequestCard key={request.id} vm={vm} request={request} nextSeat={nextSeat} />
            ))}
        </section>
    );
}

/**
 * While someone controls the host's computer, a banner at the top of the stage says who, how to take control back
 * from anywhere, and takes it back on a click. After the host takes it back, it says so for a moment.
 */
export function RemotePlayControlBanner({ vm }: { vm: RemotePlayViewModel }): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { host } = useViewModel(vm);
    if (host?.kind !== "on") return null;
    const controller = host.players.find((player) => player.control);
    if (controller) {
        return (
            <div
                className={styles.controlBanner}
                role="region"
                aria-label={_t("desktop|remote_play|control_banner_label")}
                data-testid="remote-play-control-banner"
            >
                <Avatar person={controller} size={24} />
                <div className={styles.controlBannerText}>
                    <Text size="sm" weight="semibold">
                        {_t("desktop|remote_play|control_banner", { name: controller.displayName })}
                    </Text>
                    <Text size="xs">{_t("desktop|remote_play|control_banner_hint", { stopKey: STOP_KEY })}</Text>
                </div>
                <button type="button" className={styles.bannerButton} onClick={() => vm.takeBackControl()}>
                    {_t("desktop|remote_play|take_back_control")}
                </button>
            </div>
        );
    }
    if (!host.tookBackFrom) return null;
    return (
        <div className={styles.controlBanner} data-done="true" role="status">
            <KeyboardIcon width={18} height={18} aria-hidden="true" />
            <Text size="sm" weight="semibold">
                {_t("desktop|remote_play|took_back_control", { name: host.tookBackFrom })}
            </Text>
        </div>
    );
}

function freeSeat(host: Extract<RemotePlayHostState, { kind: "on" }>): number | null {
    for (let seat = 2; seat <= host.seats; seat++) {
        if (!host.players.some((player) => player.seat === seat)) return seat;
    }
    return null;
}

/** Someone in the call, as the voice overlay over a game session shows them. */
export interface RemotePlayVoiceMember extends RemotePlayPerson {
    readonly id: string;
    readonly speaking: boolean;
    readonly muted: boolean;
    readonly deafened: boolean;
}

/** What the call stage around a game's tile lets the game's controls show and do. */
export interface RemotePlayStage {
    /** Whether the call is fullscreen. */
    readonly fullscreen: boolean;
    /** Makes the call fullscreen with this tile in focus, or windowed again. */
    toggleFullscreen(): void;
    /**
     * Whether this tile is shown as a game session: the game alone, filling the window, with its own menu instead of the
     * call around it. Fullscreen or windowed, as the person likes.
     */
    readonly session: boolean;
    /** Shows this tile as a game session, fullscreen, as joining in does. */
    openSession(): void;
    /** Goes back to the call around the game, out of fullscreen, while still playing. */
    showCall(): void;
    /** Ends showing a game session: back to the call as it was, out of fullscreen. */
    closeSession(): void;
    /** The game sound's volume in percent, or null when it has no sound of its own. */
    readonly volumePercent: number | null;
    setVolume(percent: number): void;
    readonly micMuted: boolean;
    toggleMic(): void;
    readonly deafened: boolean;
    toggleDeafened?(): void;
    /** Everyone in the call, for the voice overlay. */
    readonly members: readonly RemotePlayVoiceMember[];
}

/** Props for {@link RemotePlayTileName}. */
export interface RemotePlayTileNameProps {
    readonly vm: RemotePlayViewModel;
    /** The sharer's media identity, as {@link RemotePlayTileOverlayProps.share}. */
    readonly share: string;
    readonly displayName: string;
    /** Whether this is this device's own screen share. */
    readonly local: boolean;
    /** The name text style. */
    readonly textClassName: string;
    /** The usual name, for a screen share nobody can join in on. */
    readonly children: React.ReactNode;
}

/** A screen share's name: a shared computer says so, so people know they can join in rather than only watch. */
export function RemotePlayTileName({
    vm,
    share,
    displayName,
    local,
    textClassName,
    children,
}: RemotePlayTileNameProps): JSX.Element {
    const { translate: _t } = useI18n();
    const { host, guests } = useViewModel(vm);
    const guest = guests[share];
    const shared = local ? host?.kind === "on" : !!guest && guest.kind !== "ended";
    if (!shared) return <>{children}</>;
    return (
        <>
            <ShareComputerIcon width={14} height={14} aria-hidden="true" />
            <span className={textClassName} data-testid="remote-play-tile-name">
                {local
                    ? _t("desktop|remote_play|your_computer")
                    : _t("desktop|remote_play|computer_of", { name: displayName })}
            </span>
        </>
    );
}

/** Props for {@link RemotePlayTileOverlay}. */
export interface RemotePlayTileOverlayProps {
    vm: RemotePlayViewModel;
    /** The screen share the tile shows, named by its sharer's media identity: one person may share from two devices. */
    share: string;
    displayName: string;
    /** The tile is this device's own share. */
    local: boolean;
    /** The call stage around the tile, for playing in a game session. */
    stage?: RemotePlayStage;
    /** Takes a place of its own below the tile's content, rather than lying over the bottom of the picture. */
    inline?: boolean;
}

/**
 * This device's game with a sharer whose screen share is not on the stage right now, say while their connection
 * drops: shown above the stage, so its state and its Stop button stay in reach.
 */
export function RemotePlayDetachedStatus({
    vm,
    shares,
}: {
    vm: RemotePlayViewModel;
    /** The remote screen shares the stage shows, as given to their {@link RemotePlayTileOverlay}s. */
    shares: readonly string[];
}): JSX.Element | null {
    const { guests } = useViewModel(vm);
    const detached = Object.entries(guests).find(([share, state]) => state.kind !== "offer" && !shares.includes(share));
    if (!detached) return null;
    const [share, state] = detached;
    if (state.kind === "offer") return null;
    return (
        <div className={styles.detached} data-testid="remote-play-detached">
            <GuestStatus vm={vm} share={share} displayName={state.hostName} local={false} />
        </div>
    );
}

/**
 * What a screen share tile shows about playing: on the host's own share, the controls for letting others play; on
 * someone else's, how to join their game and how it is going.
 */
export function RemotePlayTileOverlay(props: RemotePlayTileOverlayProps): JSX.Element | null {
    if (props.local) return <HostControls {...props} />;
    if (!props.inline) return <GuestStatus {...props} />;
    return (
        <div className={styles.inline}>
            <GuestStatus {...props} />
        </div>
    );
}

function unavailableText(_t: ReturnType<typeof useI18n>["translate"], reason: RemotePlayUnavailableReason): string {
    switch (reason) {
        case "not_desktop":
            return _t("desktop|remote_play|unavailable_not_desktop");
        case "unsupported_os":
            return _t("desktop|remote_play|unavailable_os");
        case "missing_driver":
            return _t("desktop|remote_play|unavailable_driver");
        case "no_permission":
            return _t("desktop|remote_play|unavailable_permission");
        case "helper_failed":
            return _t("desktop|remote_play|unavailable_failed");
    }
}

/** The host can change each permission from the player's seat. */
function PlayerPermissions({ vm, player }: { vm: RemotePlayViewModel; player: RemotePlayPlayerEntry }): JSX.Element {
    const { translate: _t } = useI18n();
    const labels = permissionLabels(_t);
    const permissions = player.permissions ?? { controller: true, keyboard: false, mouse: false, clipboard: false };
    return (
        <div
            className={styles.permissions}
            role="group"
            aria-label={_t("desktop|remote_play|permissions_for", {
                name: player.displayName,
            })}
        >
            {(Object.keys(labels) as RemotePlayPermission[]).map((permission) => (
                <label className={styles.toggleRow} key={permission}>
                    <input
                        type="checkbox"
                        role="switch"
                        checked={permissions[permission]}
                        aria-checked={permissions[permission]}
                        disabled={
                            permission === "clipboard"
                                ? !player.canShareClipboard
                                : permission !== "controller" && !permissions[permission] && !player.canChangeControl
                        }
                        onChange={(event) =>
                            vm.setPlayerPermission(player.grantId, permission, event.currentTarget.checked)
                        }
                    />
                    <Text as="span" size="xs">
                        {labels[permission]}
                    </Text>
                </label>
            ))}
        </div>
    );
}

function phaseText(_t: ReturnType<typeof useI18n>["translate"], phase: RemotePlayPlayerEntry["phase"]): string {
    switch (phase) {
        case "waiting":
            return _t("desktop|remote_play|phase_waiting");
        case "active":
            return _t("desktop|remote_play|phase_active");
        case "idle":
            return _t("desktop|remote_play|phase_idle");
    }
}

/** The one-time driver install that stands in for "Let others play" on Windows without the driver. */
function DriverSetup({ vm, state }: { vm: RemotePlayViewModel; state: RemotePlayDriverState }): JSX.Element {
    const { translate: _t } = useI18n();
    const label = {
        ready: _t("desktop|remote_play|driver_install"),
        installing: _t("desktop|remote_play|driver_installing"),
        restart: _t("desktop|remote_play|driver_restart"),
        failed: _t("desktop|remote_play|driver_retry"),
    }[state];
    const description = {
        ready: _t("desktop|remote_play|driver_install_description"),
        installing: _t("desktop|remote_play|driver_install_description"),
        restart: _t("desktop|remote_play|driver_restart_description"),
        failed: _t("desktop|remote_play|driver_failed_description"),
    }[state];
    return (
        <div className={styles.hostDock}>
            <button
                type="button"
                className={styles.pill}
                disabled={state === "installing" || state === "restart"}
                title={description}
                aria-describedby="remote-play-driver"
                onClick={() => vm.installDriver()}
                data-testid="remote-play-install-driver"
            >
                <GamepadIcon width={16} height={16} aria-hidden="true" />
                {label}
            </button>
            <span id="remote-play-driver" className={styles.visuallyHidden}>
                {description}
            </span>
        </div>
    );
}

function HostControls({ vm }: RemotePlayTileOverlayProps): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { host, clipboardNotice, letOthersPlay } = useViewModel(vm);
    const [menuOpen, setMenuOpen] = useState(false);
    if (!host) return null;

    if (host.kind === "off") {
        // The share options turn playing on and off. Here the tile only sets up what is missing, says why it did not
        // start or that it is starting, and offers to try again; it stays quiet when the person chose not to.
        if (letOthersPlay === false) return null;
        if (host.driver) return <DriverSetup vm={vm} state={host.driver} />;
        if (!host.starting && !host.unavailable) return null;
        const reason = host.unavailable ? unavailableText(_t, host.unavailable) : undefined;
        return (
            <div className={styles.hostDock}>
                <button
                    type="button"
                    className={styles.pill}
                    disabled={host.starting || (!!host.unavailable && !RETRYABLE.has(host.unavailable))}
                    title={reason}
                    aria-describedby={reason ? "remote-play-unavailable" : undefined}
                    onClick={() => vm.startHosting()}
                    data-testid="remote-play-start"
                >
                    <ShareComputerIcon width={16} height={16} aria-hidden="true" />
                    {host.starting ? _t("desktop|remote_play|starting") : _t("desktop|remote_play|let_others_play")}
                </button>
                {reason && (
                    <span id="remote-play-unavailable" className={styles.hostReason}>
                        {reason}
                    </span>
                )}
            </div>
        );
    }

    const playing = host.players.length;
    const hasBanner = host.tookBackFrom !== null || host.players.some((player) => player.control);
    return (
        <div className={styles.hostDock} data-banner={hasBanner || undefined}>
            <button
                type="button"
                className={styles.pill}
                data-active="true"
                data-paused={host.paused ? "true" : undefined}
                aria-expanded={menuOpen}
                aria-haspopup="dialog"
                onClick={() => setMenuOpen(!menuOpen)}
                data-testid="remote-play-host-menu"
            >
                <ShareComputerIcon width={16} height={16} aria-hidden="true" />
                {host.paused
                    ? _t("desktop|remote_play|host_paused")
                    : _t("desktop|remote_play|host_players", { count: playing + 1, seats: host.seats })}
            </button>
            {clipboardNotice?.side === "host" && (
                <div className={styles.clipboardNotice}>
                    <ClipboardNotice kind={clipboardNotice.kind} />
                </div>
            )}
            {menuOpen && (
                <div
                    className={styles.hostMenu}
                    role="dialog"
                    aria-label={_t("desktop|remote_play|host_menu_label")}
                    onKeyDown={(e) => e.key === "Escape" && setMenuOpen(false)}
                >
                    <ul className={styles.seatList}>
                        <li className={styles.seat}>
                            <span className={styles.seatNumber}>1</span>
                            <Text size="sm" weight="medium">
                                {_t("desktop|remote_play|you")}
                            </Text>
                        </li>
                        {Array.from({ length: host.seats - 1 }, (_, index) => index + 2).map((seat) => {
                            const player = host.players.find((p) => p.seat === seat);
                            const watching = player?.permissions?.controller === false && !player.control;
                            return (
                                <li key={seat} className={player?.permissions ? styles.playerSeat : undefined}>
                                    <div className={styles.seat} data-empty={player ? undefined : "true"}>
                                        <span className={styles.seatNumber}>{seat}</span>
                                        {player ? (
                                            <>
                                                <Avatar person={player} size={20} />
                                                <Text size="sm" weight="medium" className={styles.seatName}>
                                                    {player.displayName}
                                                </Text>
                                                {player.control && (
                                                    <KeyboardIcon
                                                        width={16}
                                                        height={16}
                                                        className={styles.seatControl}
                                                        role="img"
                                                        aria-label={_t("desktop|remote_play|control_seat")}
                                                    />
                                                )}
                                                <span
                                                    className={styles.seatLink}
                                                    data-link={
                                                        player.direct
                                                            ? player.direct.relayed
                                                                ? "relayed"
                                                                : "direct"
                                                            : "call"
                                                    }
                                                    title={
                                                        player.direct
                                                            ? directSummary(_t, player.direct)
                                                            : _t("desktop|remote_play|stats_through_call_title", {
                                                                  name: player.displayName,
                                                              })
                                                    }
                                                    data-testid="remote-play-seat-link"
                                                >
                                                    {linkLabel(_t, player.direct)}
                                                </span>
                                                <span
                                                    className={styles.phaseDot}
                                                    data-phase={watching ? undefined : player.phase}
                                                    title={
                                                        watching
                                                            ? _t("desktop|remote_play|watching")
                                                            : phaseText(_t, player.phase)
                                                    }
                                                />
                                                <button
                                                    type="button"
                                                    className={styles.iconButton}
                                                    aria-label={_t("desktop|remote_play|remove_player", {
                                                        name: player.displayName,
                                                    })}
                                                    onClick={() => vm.removePlayer(player.grantId)}
                                                >
                                                    <CloseIcon width={16} height={16} />
                                                </button>
                                            </>
                                        ) : (
                                            <Text size="sm" className={styles.muted}>
                                                {host.open
                                                    ? _t("desktop|remote_play|seat_open")
                                                    : _t("desktop|remote_play|seat_closed")}
                                            </Text>
                                        )}
                                    </div>
                                    {player?.permissions && <PlayerPermissions vm={vm} player={player} />}
                                </li>
                            );
                        })}
                    </ul>
                    <StreamSettings vm={vm} host={host} />
                    <label className={styles.toggleRow}>
                        <input
                            type="checkbox"
                            role="switch"
                            aria-checked={host.open}
                            checked={host.open}
                            onChange={(e) => vm.setOpen(e.target.checked)}
                        />
                        <Text size="sm">{_t("desktop|remote_play|take_requests")}</Text>
                    </label>
                    <div className={styles.menuActions}>
                        <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() => vm.setPaused(!host.paused)}
                            disabled={playing === 0 && !host.paused}
                        >
                            {host.paused ? _t("desktop|remote_play|resume") : _t("desktop|remote_play|pause")}
                        </button>
                        <button
                            type="button"
                            className={styles.dangerButton}
                            onClick={() => {
                                setMenuOpen(false);
                                vm.stopHosting();
                            }}
                        >
                            {_t("desktop|remote_play|stop")}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

/** Values in a select are strings: an empty one stands for "automatic" or "as shared". */
const optionValue = (value: number | string | null): string => (value === null ? "" : String(value));
const numberOrNull = (value: string): number | null => (value === "" ? null : Number(value));

/** How the game goes straight to players: frame rate, size, bitrate and codec, folded away until wanted. */
function StreamSettings({
    vm,
    host,
}: {
    vm: RemotePlayViewModel;
    host: Extract<RemotePlayHostState, { kind: "on" }>;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const [open, setOpen] = useState(false);
    const panelId = useId();
    const panel = useRef<HTMLDivElement>(null);
    // The menu scrolls when it is taller than the tile: bring the settings into sight once unfolded.
    useEffect(() => {
        if (open) panel.current?.scrollIntoView?.({ block: "nearest" });
    }, [open]);
    const { stream } = host;
    const select = (
        label: string,
        value: string,
        options: { value: string; label: string }[],
        onChange: (value: string) => void,
    ): JSX.Element => (
        <label className={styles.settingRow}>
            <Text as="span" size="sm">
                {label}
            </Text>
            <select className={styles.select} value={value} onChange={(event) => onChange(event.target.value)}>
                {options.map((option) => (
                    <option key={option.value} value={option.value}>
                        {option.label}
                    </option>
                ))}
            </select>
        </label>
    );
    return (
        <div className={styles.streamSettings}>
            <button
                type="button"
                className={styles.disclosure}
                aria-expanded={open}
                aria-controls={open ? panelId : undefined}
                onClick={() => setOpen(!open)}
            >
                {_t("desktop|remote_play|stream_settings")}
                <ChevronDownIcon width={16} height={16} aria-hidden="true" className={styles.disclosureIcon} />
            </button>
            {open && (
                <div id={panelId} ref={panel} className={styles.settingRows}>
                    {select(
                        _t("desktop|remote_play|stream_frame_rate"),
                        optionValue(stream.frameRate),
                        REMOTE_PLAY_FRAME_RATES.map((fps) => ({
                            value: optionValue(fps),
                            label: _t("desktop|remote_play|stats_fps", { fps }),
                        })),
                        (value) => vm.setStreamSettings({ frameRate: Number(value) }),
                    )}
                    {select(
                        _t("desktop|remote_play|stream_resolution"),
                        optionValue(stream.maxHeight),
                        REMOTE_PLAY_HEIGHTS.map((height) => ({
                            value: optionValue(height),
                            label:
                                height === null
                                    ? _t("desktop|remote_play|stream_as_shared")
                                    : _t("desktop|remote_play|stream_height", { height }),
                        })),
                        (value) => vm.setStreamSettings({ maxHeight: numberOrNull(value) }),
                    )}
                    {select(
                        _t("desktop|remote_play|stream_bitrate"),
                        optionValue(stream.maxKbps),
                        REMOTE_PLAY_BITRATES.map((kbps) => ({
                            value: optionValue(kbps),
                            label:
                                kbps === null
                                    ? _t("desktop|remote_play|stream_automatic")
                                    : _t("desktop|remote_play|stats_mbps", { mbps: kbps / 1000 }),
                        })),
                        (value) => vm.setStreamSettings({ maxKbps: numberOrNull(value) }),
                    )}
                    {select(
                        _t("desktop|remote_play|stream_codec"),
                        optionValue(stream.codec),
                        [
                            { value: "", label: _t("desktop|remote_play|stream_automatic") },
                            ...host.codecs.map((codec) => ({ value: codec, label: codec })),
                        ],
                        (value) => vm.setStreamSettings({ codec: value === "" ? null : value }),
                    )}
                    <Text size="xs" className={styles.muted}>
                        {_t("desktop|remote_play|stream_settings_note")}
                    </Text>
                </div>
            )}
        </div>
    );
}

function endText(_t: ReturnType<typeof useI18n>["translate"], reason: RemotePlayEndReason, name: string): string {
    switch (reason) {
        case "declined":
            return _t("desktop|remote_play|ended_declined", { name });
        case "full":
            return _t("desktop|remote_play|ended_full");
        case "closed":
        case "stopped":
            return _t("desktop|remote_play|ended_stopped", { name });
        case "unsupported":
            return _t("desktop|remote_play|ended_unsupported", { name });
        case "removed":
            return _t("desktop|remote_play|ended_removed", { name });
        case "lost":
        case "host_left":
            return _t("desktop|remote_play|ended_lost", { name });
        case "timeout":
            return _t("desktop|remote_play|ended_timeout", { name });
        case "unreachable":
            return _t("desktop|remote_play|ended_unreachable", { name });
        case "left":
            return _t("desktop|remote_play|ended_left");
        case "reclaimed":
            return _t("desktop|remote_play|ended_reclaimed", { name });
    }
}

function GuestStatus({ vm, share, displayName, stage }: RemotePlayTileOverlayProps): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { guests, padType } = useViewModel(vm);
    const state = guests[share];
    if (!state) return null;

    switch (state.kind) {
        case "offer":
            if (!state.open) return null;
            if (state.full || state.busy) {
                return (
                    <div className={styles.guestBar} data-testid="remote-play-offer-unavailable">
                        <GamepadIcon width={16} height={16} aria-hidden="true" />
                        <Text size="sm">
                            {state.full
                                ? _t("desktop|remote_play|offer_full", { name: displayName })
                                : _t("desktop|remote_play|offer_busy", { name: displayName })}
                        </Text>
                    </div>
                );
            }
            return (
                <Offer vm={vm} share={share} displayName={displayName} state={state} padType={padType} stage={stage} />
            );
        case "requesting":
            return (
                <div
                    className={stage?.session ? styles.sessionCard : styles.guestBar}
                    role="status"
                    data-testid="remote-play-requesting"
                >
                    <span className={styles.spinner} aria-hidden="true" />
                    <Text size={stage?.session ? "md" : "sm"} weight={stage?.session ? "semibold" : undefined}>
                        {state.control
                            ? _t("desktop|remote_play|requesting_control", { name: displayName })
                            : _t("desktop|remote_play|requesting", { name: displayName })}
                    </Text>
                    <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => {
                            vm.cancelRequest();
                            // Joining showed the game alone; not joining goes back to the call.
                            stage?.closeSession();
                        }}
                    >
                        {_t("desktop|remote_play|cancel")}
                    </button>
                </div>
            );
        case "playing":
            return <RemotePlayGame vm={vm} state={state} hostName={displayName} stage={stage} />;
        case "ended":
            if (stage?.session) {
                return (
                    <div className={styles.sessionCard} role="status" data-testid="remote-play-ended">
                        <Text size="md" weight="semibold">
                            {endText(_t, state.reason, displayName)}
                        </Text>
                        <button
                            type="button"
                            className={styles.primaryButton}
                            onClick={() => {
                                vm.dismiss(share);
                                stage.closeSession();
                            }}
                        >
                            {_t("desktop|remote_play|back_to_call")}
                        </button>
                    </div>
                );
            }
            return (
                <div className={styles.guestBar} role="status" data-testid="remote-play-ended">
                    <Text size="sm">{endText(_t, state.reason, displayName)}</Text>
                    <button
                        type="button"
                        className={styles.iconButton}
                        aria-label={_t("desktop|remote_play|dismiss")}
                        onClick={() => vm.dismiss(share)}
                    >
                        <CloseIcon width={16} height={16} />
                    </button>
                </div>
            );
    }
}

/**
 * A sharer's invitation to join in on their computer. Nothing joins by accident: "Join in" opens a short choice, to play
 * with a controller or, where the sharer can give it, with this device's keyboard and mouse. Choosing shows the game
 * alone, fullscreen, as playing does, while the sharer answers.
 */
function Offer({
    vm,
    share,
    displayName,
    state,
    padType,
    stage,
}: {
    vm: RemotePlayViewModel;
    share: string;
    displayName: string;
    state: Extract<RemotePlayGuestState, { kind: "offer" }>;
    padType: RemotePlayPadType;
    stage?: RemotePlayStage;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const [open, setOpen] = useState(false);
    const sheetId = useId();
    const titleId = useId();
    const joinButton = useRef<HTMLButtonElement>(null);
    const sheet = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (open) sheet.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }, [open]);

    const close = (): void => {
        setOpen(false);
        joinButton.current?.focus();
    };
    const join = (control: boolean): void => {
        setOpen(false);
        stage?.openSession();
        if (control) vm.requestControl(share);
        else vm.requestToPlay(share);
    };
    const padName =
        padType === "dualshock4"
            ? _t("desktop|remote_play|controller_dualshock4")
            : _t("desktop|remote_play|controller_xbox360");

    // With only a controller to join with, "Join in" joins at once; with the keyboard and mouse too, it asks which.
    const choose = state.control;
    return (
        <>
            <div className={styles.guestBar} data-invite="true" data-testid="remote-play-offer">
                <ShareComputerIcon width={18} height={18} aria-hidden="true" className={styles.pulse} />
                <Text size="sm" weight="medium">
                    {state.hasController || state.control
                        ? _t("desktop|remote_play|offer_ask", { name: displayName })
                        : _t("desktop|remote_play|offer_connect_controller", { name: displayName })}
                </Text>
                {(state.hasController || state.control) && (
                    <button
                        ref={joinButton}
                        type="button"
                        className={styles.primaryButton}
                        aria-expanded={choose ? open : undefined}
                        aria-haspopup={choose ? "dialog" : undefined}
                        aria-controls={choose && open ? sheetId : undefined}
                        onClick={() => (choose ? setOpen(!open) : join(false))}
                        data-testid={choose ? "remote-play-join-in" : "remote-play-join"}
                    >
                        {_t("desktop|remote_play|ask_to_play")}
                    </button>
                )}
            </div>
            {open && (
                <div
                    className={styles.joinBackdrop}
                    onClick={(event) => event.target === event.currentTarget && close()}
                    onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.stopPropagation();
                        close();
                    }}
                >
                    <div
                        ref={sheet}
                        id={sheetId}
                        className={styles.joinSheet}
                        role="dialog"
                        aria-labelledby={titleId}
                        data-testid="remote-play-join-sheet"
                    >
                        <Text size="md" weight="semibold" id={titleId}>
                            {_t("desktop|remote_play|join_title", { name: displayName })}
                        </Text>
                        <JoinOption
                            icon={<GamepadIcon width={22} height={22} aria-hidden="true" />}
                            label={_t("desktop|remote_play|join_controller")}
                            description={
                                state.hasController
                                    ? _t("desktop|remote_play|join_controller_ready", { type: padName })
                                    : _t("desktop|remote_play|join_controller_missing")
                            }
                            disabled={!state.hasController}
                            onClick={() => join(false)}
                            testId="remote-play-join"
                        />
                        <JoinOption
                            icon={<KeyboardIcon width={22} height={22} aria-hidden="true" />}
                            label={_t("desktop|remote_play|ask_for_control")}
                            description={
                                state.controlNeedsVerifiedDevice
                                    ? _t("desktop|remote_play|join_control_unverified")
                                    : _t("desktop|remote_play|ask_for_control_description", { name: displayName })
                            }
                            disabled={state.controlNeedsVerifiedDevice}
                            onClick={() => join(true)}
                            testId="remote-play-ask-control"
                        />
                        {state.hasController && (
                            <label className={styles.joinPadType}>
                                <Text as="span" size="xs" className={styles.muted}>
                                    {_t("desktop|remote_play|controller_type")}
                                </Text>
                                <select
                                    className={styles.controllerSelect}
                                    value={padType}
                                    onChange={(event) =>
                                        vm.setPadType(event.target.value === "dualshock4" ? "dualshock4" : "xbox360")
                                    }
                                >
                                    <option value="xbox360">{_t("desktop|remote_play|controller_xbox360")}</option>
                                    <option value="dualshock4">
                                        {_t("desktop|remote_play|controller_dualshock4")}
                                    </option>
                                </select>
                            </label>
                        )}
                        <button type="button" className={styles.secondaryButton} onClick={close}>
                            {_t("desktop|remote_play|cancel")}
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}

/** One way to join in, as a large button with what it means under its name. */
function JoinOption({
    icon,
    label,
    description,
    disabled,
    onClick,
    testId,
}: {
    icon: JSX.Element;
    label: string;
    description: string;
    disabled?: boolean;
    onClick: () => void;
    testId: string;
}): JSX.Element {
    const labelId = useId();
    const descriptionId = useId();
    return (
        <button
            type="button"
            className={styles.joinOption}
            disabled={disabled}
            aria-labelledby={labelId}
            aria-describedby={descriptionId}
            onClick={onClick}
            data-testid={testId}
        >
            {icon}
            <span className={styles.joinOptionText}>
                <Text as="span" size="sm" weight="semibold" id={labelId}>
                    {label}
                </Text>
                <Text as="span" size="xs" className={styles.muted} id={descriptionId}>
                    {description}
                </Text>
            </span>
        </button>
    );
}
