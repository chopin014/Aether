/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { Text } from "@vector-im/compound-web";
import { CloseIcon, ErrorSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { type ViewModel, useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { GamepadIcon } from "./GamepadIcon";
import styles from "./RemotePlayView.module.css";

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

/** Someone asking the host to play. */
export interface RemotePlayRequestEntry extends RemotePlayPerson {
    readonly id: string;
    readonly trust: RemotePlayTrust;
}

/** Someone playing on the host's game. */
export interface RemotePlayPlayerEntry extends RemotePlayPerson {
    readonly grantId: string;
    /** Player number, from 2; the host is player 1. */
    readonly seat: number;
    /** Waiting for their controller to be at rest, playing, or idle. */
    readonly phase: "waiting" | "active" | "idle";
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
    | "host_left";

/** A guest's view of one sharer's game. */
export type RemotePlayGuestState =
    | {
          readonly kind: "offer";
          readonly open: boolean;
          readonly full: boolean;
          /** Whether a controller this app can read is connected. */
          readonly hasController: boolean;
          /** Whether pressing a button on a controller asks to play this game: it is the only one on offer. */
          readonly pressToJoin: boolean;
          /** Whether this device is already asking to play, or playing, another game, so it cannot ask this one. */
          readonly busy: boolean;
      }
    | { readonly kind: "requesting"; readonly hostName: string }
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
      }
    | { readonly kind: "ended"; readonly hostName: string; readonly reason: RemotePlayEndReason };

export interface RemotePlayViewSnapshot {
    /** The host's controls; null unless this device shares its screen. */
    readonly host: RemotePlayHostState | null;
    /** Requests waiting for the host's answer, oldest first. */
    readonly requests: readonly RemotePlayRequestEntry[];
    /** This device's state with each screen share offering to let people play, by the sharer's media identity. */
    readonly guests: Readonly<Record<string, RemotePlayGuestState>>;
}

export interface RemotePlayViewActions {
    /** Lets others ask to play on the shared screen. */
    startHosting(): void;
    /** Installs the missing virtual controller driver, then lets others play. */
    installDriver(): void;
    /** Removes every player and stops taking requests. */
    stopHosting(): void;
    setOpen(open: boolean): void;
    setPaused(paused: boolean): void;
    allow(requestId: string): void;
    decline(requestId: string): void;
    removePlayer(grantId: string): void;
    /** Asks the device behind a screen share to play. */
    requestToPlay(share: string): void;
    /**
     * Says which remote screen shares a stage shows with their remote play overlay, by media identity, until the
     * returned function is called. A button press only asks to join a game some stage shows.
     */
    showShares(shares: readonly string[]): () => void;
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
                <div
                    key={request.id}
                    className={styles.requestCard}
                    role="alertdialog"
                    aria-labelledby={`remote-play-request-${request.id}`}
                    data-testid="remote-play-request"
                >
                    <div className={styles.requestHeader}>
                        <Avatar person={request} size={40} />
                        <div className={styles.requestText}>
                            <Text size="md" weight="semibold" id={`remote-play-request-${request.id}`}>
                                {_t("desktop|remote_play|request_title", { name: request.displayName })}
                            </Text>
                            <Text size="sm" className={styles.muted}>
                                {nextSeat
                                    ? _t("desktop|remote_play|request_detail_seat", { seat: nextSeat })
                                    : _t("desktop|remote_play|request_detail")}
                            </Text>
                        </div>
                    </div>
                    {request.trust === "unverified" && (
                        <div className={styles.trustWarning} role="note">
                            <ErrorSolidIcon width={16} height={16} aria-hidden="true" />
                            <Text size="sm">
                                {_t("desktop|remote_play|unverified_warning", { name: request.displayName })}
                            </Text>
                        </div>
                    )}
                    <div className={styles.requestActions}>
                        <button type="button" className={styles.secondaryButton} onClick={() => vm.decline(request.id)}>
                            {_t("desktop|remote_play|decline")}
                        </button>
                        <button type="button" className={styles.primaryButton} onClick={() => vm.allow(request.id)}>
                            <GamepadIcon width={16} height={16} aria-hidden="true" />
                            {_t("desktop|remote_play|allow")}
                        </button>
                    </div>
                </div>
            ))}
        </section>
    );
}

function freeSeat(host: Extract<RemotePlayHostState, { kind: "on" }>): number | null {
    for (let seat = 2; seat <= host.seats; seat++) {
        if (!host.players.some((player) => player.seat === seat)) return seat;
    }
    return null;
}

/** Props for {@link RemotePlayTileOverlay}. */
export interface RemotePlayTileOverlayProps {
    vm: RemotePlayViewModel;
    /** The screen share the tile shows, named by its sharer's media identity: one person may share from two devices. */
    share: string;
    displayName: string;
    /** The tile is this device's own share. */
    local: boolean;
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
    return props.local ? <HostControls {...props} /> : <GuestStatus {...props} />;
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
    const { host } = useViewModel(vm);
    const [menuOpen, setMenuOpen] = useState(false);
    if (!host) return null;

    if (host.kind === "off") {
        if (host.driver) return <DriverSetup vm={vm} state={host.driver} />;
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
                    <GamepadIcon width={16} height={16} aria-hidden="true" />
                    {host.starting ? _t("desktop|remote_play|starting") : _t("desktop|remote_play|let_others_play")}
                </button>
                {reason && (
                    <span id="remote-play-unavailable" className={styles.visuallyHidden}>
                        {reason}
                    </span>
                )}
            </div>
        );
    }

    const playing = host.players.length;
    return (
        <div className={styles.hostDock}>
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
                <GamepadIcon width={16} height={16} aria-hidden="true" />
                {host.paused
                    ? _t("desktop|remote_play|host_paused")
                    : _t("desktop|remote_play|host_players", { count: playing + 1, seats: host.seats })}
            </button>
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
                            return (
                                <li key={seat} className={styles.seat} data-empty={player ? undefined : "true"}>
                                    <span className={styles.seatNumber}>{seat}</span>
                                    {player ? (
                                        <>
                                            <Avatar person={player} size={20} />
                                            <Text size="sm" weight="medium" className={styles.seatName}>
                                                {player.displayName}
                                            </Text>
                                            <span
                                                className={styles.phaseDot}
                                                data-phase={player.phase}
                                                title={phaseText(_t, player.phase)}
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
                                </li>
                            );
                        })}
                    </ul>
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
    }
}

function GuestStatus({ vm, share, displayName }: RemotePlayTileOverlayProps): JSX.Element | null {
    const { translate: _t } = useI18n();
    const { guests } = useViewModel(vm);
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
                <div className={styles.guestBar} data-invite="true" data-testid="remote-play-offer">
                    <GamepadIcon width={18} height={18} aria-hidden="true" className={styles.pulse} />
                    <Text size="sm" weight="medium">
                        {state.pressToJoin
                            ? _t("desktop|remote_play|offer_press_any_button")
                            : state.hasController
                              ? _t("desktop|remote_play|offer_ask", { name: displayName })
                              : _t("desktop|remote_play|offer_connect_controller", { name: displayName })}
                    </Text>
                    <button type="button" className={styles.primaryButton} onClick={() => vm.requestToPlay(share)}>
                        {_t("desktop|remote_play|ask_to_play")}
                    </button>
                </div>
            );
        case "requesting":
            return (
                <div className={styles.guestBar} role="status" data-testid="remote-play-requesting">
                    <span className={styles.spinner} aria-hidden="true" />
                    <Text size="sm">{_t("desktop|remote_play|requesting", { name: displayName })}</Text>
                    <button type="button" className={styles.secondaryButton} onClick={() => vm.cancelRequest()}>
                        {_t("desktop|remote_play|cancel")}
                    </button>
                </div>
            );
        case "playing": {
            let hint: string | null = null;
            if (state.reconnecting) hint = _t("desktop|remote_play|reconnecting");
            else if (!state.controllerConnected) hint = _t("desktop|remote_play|controller_disconnected");
            else if (state.stalled) hint = _t("desktop|remote_play|stalled", { name: displayName });
            else if (state.status === "paused") hint = _t("desktop|remote_play|paused_by_host", { name: displayName });
            else if (state.status === "waiting") hint = _t("desktop|remote_play|release_to_start");
            else if (state.status === "starting") hint = _t("desktop|remote_play|connecting");
            const warn = state.reconnecting || !state.controllerConnected || state.stalled;
            return (
                <div className={styles.guestBar} data-playing="true" data-testid="remote-play-playing">
                    <span className={styles.playerBadge}>
                        <GamepadIcon width={16} height={16} aria-hidden="true" />
                        {_t("desktop|remote_play|player_number", { seat: state.seat })}
                    </span>
                    {state.roundTripMs !== null && !warn && (
                        <span
                            className={styles.latency}
                            data-quality={state.roundTripMs < 60 ? "good" : state.roundTripMs < 120 ? "fair" : "poor"}
                            title={_t("desktop|remote_play|latency_title")}
                        >
                            {_t("desktop|remote_play|latency", { ms: Math.round(state.roundTripMs) })}
                        </span>
                    )}
                    {hint && (
                        <Text size="sm" className={warn ? styles.warning : styles.muted} role="status">
                            {hint}
                        </Text>
                    )}
                    <button type="button" className={styles.secondaryButton} onClick={() => vm.leaveGame()}>
                        {_t("desktop|remote_play|leave")}
                    </button>
                </div>
            );
        }
        case "ended":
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
