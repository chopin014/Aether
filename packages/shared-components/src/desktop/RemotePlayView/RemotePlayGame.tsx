import type { RemotePlayPermission } from "shared-types";
import React, {
    type JSX,
    type PointerEvent as ReactPointerEvent,
    useCallback,
    useEffect,
    useId,
    useRef,
    useState,
} from "react";
import { Text } from "@vector-im/compound-web";
import {
    ChevronDownIcon,
    CollapseIcon,
    ExpandIcon,
    HeadphonesOffSolidIcon,
    HeadphonesSolidIcon,
    KeyboardIcon,
    MicOffSolidIcon,
    MicOnSolidIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { useViewModel } from "../../core/viewmodel";
import { useI18n } from "../../core/i18n/i18nContext";
import { ClipboardNotice, permissionLabels } from "./RemotePlayPermissions";
import { GamepadIcon } from "./GamepadIcon";
import { directSummary, StatsOverlay, useStatsShortcut } from "./RemotePlayStats";
import type {
    RemotePlayGuestState,
    RemotePlayStage,
    RemotePlayViewModel,
    RemotePlayVoiceMember,
    RemotePlayVoiceOverlay,
} from "./RemotePlayView";
import styles from "./RemotePlayGame.module.css";

type Playing = Extract<RemotePlayGuestState, { kind: "playing" }>;
type Translate = ReturnType<typeof useI18n>["translate"];

/** Holding Escape this long gives the mouse and keyboard back while the keyboard is locked to the game. */
const RELEASE_HOLD_MS = 1000;
/** How long the reminder of how to let go stays after taking control. */
const CAPTURED_TOAST_MS = 4000;

/** The Keyboard Lock API: lets a fullscreen page have keys such as Escape and Alt+Tab. */
interface KeyboardLock {
    lock(keyCodes?: string[]): Promise<void>;
    unlock(): void;
}

/** The window's keyboard lock: missing in some browsers, whatever the types say. */
function keyboardOf(win: Window | null): KeyboardLock | undefined {
    return win ? (Reflect.get(win.navigator, "keyboard") as KeyboardLock | undefined) : undefined;
}

function statusHint(_t: Translate, state: Playing, hostName: string): { text: string; warn: boolean } | null {
    if (state.reconnecting) return { text: _t("desktop|remote_play|reconnecting"), warn: true };
    // Playing with the keyboard and mouse needs no controller: say nothing about one that is missing.
    const padMatters = state.permissions?.controller !== false && (!state.control || state.controllerConnected);
    if (padMatters && !state.controllerConnected) {
        return { text: _t("desktop|remote_play|controller_disconnected"), warn: true };
    }
    if (state.stalled) return { text: _t("desktop|remote_play|stalled", { name: hostName }), warn: true };
    if (state.status === "paused") {
        return { text: _t("desktop|remote_play|paused_by_host", { name: hostName }), warn: false };
    }
    if (padMatters && state.status === "waiting") {
        return { text: _t("desktop|remote_play|release_to_start"), warn: false };
    }
    if (!state.control && state.permissions?.controller === false)
        return { text: _t("desktop|remote_play|watching"), warn: false };
    if (state.status === "starting") return { text: _t("desktop|remote_play|connecting"), warn: false };
    return null;
}

function Latency({ ms }: { ms: number }): JSX.Element {
    const { translate: _t } = useI18n();
    return (
        <span
            className={styles.latency}
            data-quality={ms < 60 ? "good" : ms < 120 ? "fair" : "poor"}
            title={_t("desktop|remote_play|latency_title")}
        >
            {_t("desktop|remote_play|latency", { ms: Math.round(ms) })}
        </span>
    );
}

/** The game straight from the sharer's computer, over the call's own picture of it. */
function DirectPicture({ vm }: { vm: RemotePlayViewModel }): JSX.Element {
    const attach = useCallback((video: HTMLVideoElement | null) => vm.attachPicture(video), [vm]);
    return (
        <video
            ref={attach}
            className={styles.picture}
            autoPlay
            muted
            playsInline
            disablePictureInPicture
            aria-hidden="true"
            data-testid="remote-play-picture"
        />
    );
}

/** Props for {@link RemotePlayGame}. */
interface RemotePlayGameProps {
    vm: RemotePlayViewModel;
    state: Playing;
    /** The sharer's name. */
    hostName: string;
    /** The call stage around the game's tile, when shown on one. */
    stage?: RemotePlayStage;
}

/**
 * A game this device plays on someone's shared screen: how it is going and how to stop, in a bar on the tile or, when
 * played fullscreen, in a small applet out of the game's way. With control of the sharer's keyboard and mouse, the
 * tile takes this device's keyboard and mouse on a click, until Escape.
 */
export function RemotePlayGame({ vm, state, hostName, stage }: RemotePlayGameProps): JSX.Element {
    const { translate: _t } = useI18n();
    const { voiceOverlay, statsOverlay, clipboardNotice } = useViewModel(vm);
    const captureRef = useRef<HTMLButtonElement>(null);
    // The window this game is shown in, which may be a popped-out one, for the connection details shortcut.
    const [win, setWin] = useState<Window | null>(null);
    const anchor = useCallback((element: HTMLElement | null) => setWin(element?.ownerDocument.defaultView ?? null), []);
    useStatsShortcut(vm, win);
    const fullscreen = !!stage?.fullscreen;
    const hint = statusHint(_t, state, hostName);
    const capture = (): void => captureRef.current?.click();

    return (
        <>
            <span ref={anchor} hidden />
            {state.direct && <DirectPicture vm={vm} />}
            {statsOverlay && <StatsOverlay state={state} />}
            {clipboardNotice?.side === "guest" && (
                <div className={styles.clipboardNotice}>
                    <ClipboardNotice kind={clipboardNotice.kind} />
                </div>
            )}
            {state.control && (
                <ControlCapture
                    key={state.permissions?.mouse === false ? "keyboard" : "pointer"}
                    keyboard={state.permissions?.keyboard ?? true}
                    mouse={state.permissions?.mouse ?? true}
                    layerRef={captureRef}
                    vm={vm}
                    hostName={hostName}
                    captured={state.captured}
                    fullscreen={fullscreen}
                />
            )}
            {fullscreen && stage ? (
                <>
                    {voiceOverlay !== "off" && <VoiceOverlay members={stage.members} overlay={voiceOverlay} />}
                    <PlayApplet
                        vm={vm}
                        state={state}
                        hostName={hostName}
                        stage={stage}
                        hint={hint}
                        voiceOverlay={voiceOverlay}
                        onCapture={capture}
                    />
                </>
            ) : (
                <div
                    className={styles.bar}
                    data-permissions={!!state.permissions || undefined}
                    data-testid="remote-play-playing"
                >
                    <span className={styles.playerBadge}>
                        <GamepadIcon width={16} height={16} aria-hidden="true" />
                        {_t("desktop|remote_play|player_number", { seat: state.seat })}
                    </span>
                    {state.permissions && <GuestPermissions vm={vm} state={state} />}
                    {!state.permissions && state.control && (
                        <span className={styles.controlBadge} title={_t("desktop|remote_play|control_badge_title")}>
                            <KeyboardIcon width={16} height={16} aria-hidden="true" />
                            {_t("desktop|remote_play|control_badge")}
                        </span>
                    )}
                    {state.roundTripMs !== null && state.permissions?.controller !== false && !hint?.warn && (
                        <Latency ms={state.roundTripMs} />
                    )}
                    {state.direct && (
                        <button
                            type="button"
                            className={styles.directBadge}
                            title={`${directSummary(_t, state.direct)}\n${_t("desktop|remote_play|stats_toggle_hint")}`}
                            aria-pressed={statsOverlay}
                            onClick={() => vm.toggleStatsOverlay()}
                            data-testid="remote-play-direct"
                        >
                            {state.direct.relayed
                                ? _t("desktop|remote_play|stats_relayed")
                                : _t("desktop|remote_play|direct")}
                        </button>
                    )}
                    {hint && (
                        <Text size="sm" className={hint.warn ? styles.warning : styles.muted} role="status">
                            {hint.text}
                        </Text>
                    )}
                    {stage && (
                        <button
                            type="button"
                            className={styles.iconButton}
                            aria-label={_t("desktop|remote_play|play_fullscreen")}
                            title={_t("desktop|remote_play|play_fullscreen")}
                            onClick={() => stage.toggleFullscreen()}
                            data-testid="remote-play-fullscreen"
                        >
                            <ExpandIcon width={18} height={18} />
                        </button>
                    )}
                    <button type="button" className={styles.secondaryButton} onClick={() => vm.leaveGame()}>
                        {_t("desktop|remote_play|leave")}
                    </button>
                </div>
            )}
        </>
    );
}

/** The permissions granted by the host and the guest's local clipboard switch. */
function GuestPermissions({ vm, state }: { vm: RemotePlayViewModel; state: Playing }): JSX.Element | null {
    const { translate: _t } = useI18n();
    const permissions = state.permissions;
    if (!permissions) return null;
    const labels = permissionLabels(_t);
    const granted = (Object.keys(labels) as RemotePlayPermission[]).filter((permission) => permissions[permission]);
    return (
        <>
            {granted.length > 0 && (
                <Text as="span" size="xs" className={styles.muted}>
                    {granted.map((permission) => labels[permission]).join(" · ")}
                </Text>
            )}
            {permissions.clipboard && state.canShareClipboard && (
                <button
                    type="button"
                    className={styles.secondaryButton}
                    aria-pressed={state.clipboardEnabled ?? false}
                    onClick={() => vm.setClipboardEnabled(!state.clipboardEnabled)}
                    title={_t("desktop|remote_play|clipboard_hint")}
                >
                    {_t("desktop|remote_play|share_my_clipboard")}
                </button>
            )}
        </>
    );
}

interface ControlCaptureProps {
    /** The layer: clicking it takes the keyboard and mouse. */
    layerRef: React.RefObject<HTMLButtonElement | null>;
    vm: RemotePlayViewModel;
    hostName: string;
    captured: boolean;
    fullscreen: boolean;
    keyboard: boolean;
    mouse: boolean;
}

/**
 * The layer over the game that takes this device's keyboard and mouse: a click locks the pointer to it, and every key
 * and mouse movement then goes to the sharer instead of this app. Escape gives them back; while the game is
 * fullscreen and the keyboard is locked to it, a tap of Escape goes to the game and holding it gives them back.
 */
function ControlCapture({
    layerRef,
    vm,
    hostName,
    captured,
    fullscreen,
    keyboard: keyboardGranted,
    mouse,
}: ControlCaptureProps): JSX.Element {
    const { translate: _t } = useI18n();
    const [locked, setLocked] = useState(false);
    const [keyboardLocked, setKeyboardLocked] = useState(false);
    const [toast, setToast] = useState(false);
    const hintId = useId();

    // The pointer lock is what capturing is: follow it, and give it up when this layer goes.
    useEffect(() => {
        const layer = layerRef.current;
        const doc = layer?.ownerDocument;
        if (!layer || !doc) return;
        if (!mouse) return () => vm.setControlCaptured(false);
        const onChange = (): void => {
            const isLocked = doc.pointerLockElement === layer;
            setLocked(isLocked);
            vm.setControlCaptured(isLocked);
        };
        doc.addEventListener("pointerlockchange", onChange);
        return () => {
            doc.removeEventListener("pointerlockchange", onChange);
            if (doc.pointerLockElement === layer) doc.exitPointerLock();
            vm.setControlCaptured(false);
        };
    }, [vm, layerRef, mouse]);

    // The game let go by itself, say when the window lost focus: the pointer goes back too.
    const wasCaptured = useRef(false);
    useEffect(() => {
        const layer = layerRef.current;
        if (wasCaptured.current && !captured && layer && layer.ownerDocument.pointerLockElement === layer) {
            layer.ownerDocument.exitPointerLock();
        }
        if (!mouse && wasCaptured.current && !captured) setLocked(false);
        wasCaptured.current = captured;
    }, [captured, layerRef, mouse]);

    // In fullscreen, ask for the keyboard too, so Escape and system shortcuts reach the game.
    useEffect(() => {
        const layer = layerRef.current;
        const keyboard = keyboardOf(layer?.ownerDocument.defaultView ?? null);
        if (!locked || !fullscreen || !keyboard || !keyboardGranted || !mouse) {
            setKeyboardLocked(false);
            return;
        }
        let cancelled = false;
        keyboard.lock().then(
            () => !cancelled && setKeyboardLocked(true),
            () => !cancelled && setKeyboardLocked(false),
        );
        return () => {
            cancelled = true;
            keyboard.unlock();
            setKeyboardLocked(false);
        };
    }, [locked, fullscreen, layerRef, keyboardGranted, mouse]);

    useEffect(() => {
        if (!locked) return;
        setToast(true);
        const timer = setTimeout(() => setToast(false), CAPTURED_TOAST_MS);
        return () => clearTimeout(timer);
    }, [locked]);

    // While captured, every key and mouse event belongs to the game, not to this app's shortcuts.
    useEffect(() => {
        const layer = layerRef.current;
        const doc = layer?.ownerDocument;
        if (!locked || !layer || !doc) return;
        let escapeTimer: ReturnType<typeof setTimeout> | undefined;
        let escapeDown = false;
        // The lock can go before this listener does: input after that is this app's again.
        const held = (): boolean => (mouse ? doc.pointerLockElement === layer : doc.activeElement === layer);
        const onKey = (event: KeyboardEvent): void => {
            if (!held() || !keyboardGranted) return;
            event.preventDefault();
            event.stopPropagation();
            const down = event.type === "keydown";
            if (event.code === "Escape") {
                if (!mouse) {
                    layer.blur();
                    return;
                }
                // Without the keyboard lock, the browser gives the pointer back on Escape itself.
                if (!keyboardLocked) return;
                if (down && !event.repeat) {
                    escapeDown = true;
                    escapeTimer = setTimeout(() => {
                        escapeDown = false;
                        doc.exitPointerLock();
                    }, RELEASE_HOLD_MS);
                } else if (!down && escapeDown) {
                    // A tap: the game gets the whole press now.
                    clearTimeout(escapeTimer);
                    escapeDown = false;
                    vm.controlKey("Escape", true);
                    vm.controlKey("Escape", false);
                }
                return;
            }
            if (down && event.repeat) return;
            vm.controlKey(event.code, down);
        };
        const onMouse = (event: MouseEvent): void => {
            if (!mouse || !held()) return;
            event.preventDefault();
            if (event.type === "mousemove") vm.controlMove(event.movementX, event.movementY);
            else if (event.type === "mousedown" || event.type === "mouseup") {
                vm.controlButton(event.button, event.type === "mousedown");
            }
        };
        const onWheel = (event: WheelEvent): void => {
            if (!mouse || !held()) return;
            event.preventDefault();
            vm.controlWheel(event.deltaX, event.deltaY, event.deltaMode);
        };
        const prevent = (event: Event): void => {
            if (mouse && held()) event.preventDefault();
        };
        const options = { capture: true, passive: false };
        doc.addEventListener("keydown", onKey, options);
        doc.addEventListener("keyup", onKey, options);
        doc.addEventListener("mousemove", onMouse, options);
        doc.addEventListener("mousedown", onMouse, options);
        doc.addEventListener("mouseup", onMouse, options);
        doc.addEventListener("wheel", onWheel, options);
        doc.addEventListener("contextmenu", prevent, options);
        doc.addEventListener("auxclick", prevent, options);
        return () => {
            clearTimeout(escapeTimer);
            doc.removeEventListener("keydown", onKey, options);
            doc.removeEventListener("keyup", onKey, options);
            doc.removeEventListener("mousemove", onMouse, options);
            doc.removeEventListener("mousedown", onMouse, options);
            doc.removeEventListener("mouseup", onMouse, options);
            doc.removeEventListener("wheel", onWheel, options);
            doc.removeEventListener("contextmenu", prevent, options);
            doc.removeEventListener("auxclick", prevent, options);
        };
    }, [locked, keyboardLocked, vm, layerRef, keyboardGranted, mouse]);

    const release = keyboardLocked ? _t("desktop|remote_play|release_hold_esc") : _t("desktop|remote_play|release_esc");
    return (
        <>
            <button
                ref={layerRef}
                type="button"
                className={styles.captureLayer}
                data-captured={locked || undefined}
                data-pointer={mouse || undefined}
                aria-label={
                    locked
                        ? _t("desktop|remote_play|captured_toast", { name: hostName })
                        : _t("desktop|remote_play|capture_prompt", { name: hostName })
                }
                aria-describedby={hintId}
                onBlur={() => {
                    if (!mouse && locked) {
                        setLocked(false);
                        vm.setControlCaptured(false);
                    }
                }}
                onClick={(event) => {
                    if (locked) return;
                    const layer = event.currentTarget;
                    if (!mouse) {
                        layer.focus();
                        setLocked(true);
                        vm.setControlCaptured(true);
                        return;
                    }
                    try {
                        // Raw movement where the browser has it: games want the mouse's own motion, unaccelerated.
                        const result = layer.requestPointerLock({ unadjustedMovement: true }) as unknown;
                        if (result instanceof Promise) {
                            result.catch(() => layer.isConnected && void layer.requestPointerLock());
                        }
                    } catch {
                        void layer.requestPointerLock();
                    }
                }}
                data-testid="remote-play-capture"
            >
                {!locked && (
                    <span className={styles.capturePrompt} aria-hidden="true">
                        <KeyboardIcon width={24} height={24} aria-hidden="true" />
                        <Text as="span" size="md" weight="semibold">
                            {_t("desktop|remote_play|capture_prompt", { name: hostName })}
                        </Text>
                    </span>
                )}
                <span id={hintId} className={locked ? styles.visuallyHidden : styles.captureHint} aria-hidden="true">
                    {mouse ? _t("desktop|remote_play|capture_hint") : _t("desktop|remote_play|capture_keyboard_hint")}
                </span>
            </button>
            {locked && (
                <div className={styles.toast} data-visible={toast || undefined} role="status">
                    <KeyboardIcon width={16} height={16} aria-hidden="true" />
                    <Text as="span" size="sm" weight="medium">
                        {_t("desktop|remote_play|captured_toast", { name: hostName })}
                    </Text>
                    <kbd className={styles.kbd}>{release}</kbd>
                </div>
            )}
        </>
    );
}

/** Members to show over the game: everyone, or only people talking. */
function shownMembers(
    members: readonly RemotePlayVoiceMember[],
    overlay: RemotePlayVoiceOverlay,
): RemotePlayVoiceMember[] {
    return overlay === "speaking" ? members.filter((member) => member.speaking) : [...members];
}

/** The call's voice members over a fullscreen game, as in a game overlay: who is here, and who is talking. */
function VoiceOverlay({
    members,
    overlay,
}: {
    members: readonly RemotePlayVoiceMember[];
    overlay: RemotePlayVoiceOverlay;
}): JSX.Element {
    const { translate: _t } = useI18n();
    const shown = shownMembers(members, overlay);
    return (
        <ul className={styles.voiceOverlay} aria-label={_t("desktop|remote_play|voice_overlay_label")}>
            {shown.map((member) => (
                <li key={member.id} className={styles.voiceMember} data-speaking={member.speaking || undefined}>
                    <span className={styles.voiceAvatar} aria-hidden="true">
                        {member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : member.initialLetter}
                    </span>
                    <span className={styles.voiceName}>{member.displayName}</span>
                    {member.deafened ? (
                        <HeadphonesOffSolidIcon
                            width={14}
                            height={14}
                            className={styles.voiceIcon}
                            aria-label={_t("desktop|remote_play|member_deafened")}
                        />
                    ) : (
                        member.muted && (
                            <MicOffSolidIcon
                                width={14}
                                height={14}
                                className={styles.voiceIcon}
                                aria-label={_t("desktop|remote_play|member_muted")}
                            />
                        )
                    )}
                </li>
            ))}
        </ul>
    );
}

interface PlayAppletProps {
    vm: RemotePlayViewModel;
    state: Playing;
    hostName: string;
    stage: RemotePlayStage;
    hint: { text: string; warn: boolean } | null;
    voiceOverlay: RemotePlayVoiceOverlay;
    onCapture: () => void;
}

/** Moving the applet less than this is a click, not a drag. */
const DRAG_THRESHOLD_PX = 4;

/**
 * The fullscreen game's controls, folded into a small button that can be dragged out of the game's way: the
 * input, the connection, the view, the call and stopping.
 */
function PlayApplet({ vm, state, hostName, stage, hint, voiceOverlay, onCapture }: PlayAppletProps): JSX.Element {
    const { translate: _t } = useI18n();
    const { statsOverlay } = useViewModel(vm);
    const [open, setOpen] = useState(false);
    const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const drag = useRef<{ startX: number; startY: number; left: number; top: number; moved: boolean } | null>(null);
    const panelId = useId();
    const titleId = useId();

    // The panel takes focus when opened, so Tab goes through it, and gives it back to the applet when closed.
    useEffect(() => {
        if (open) panelRef.current?.focus();
    }, [open]);

    // Taking control locks the pointer: the panel is out of reach until Escape, so it closes.
    useEffect(() => {
        if (state.captured) setOpen(false);
    }, [state.captured]);

    const close = (): void => {
        setOpen(false);
        buttonRef.current?.focus();
    };

    const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
        const wrapper = wrapperRef.current;
        if (!wrapper || event.button !== 0) return;
        drag.current = {
            startX: event.clientX,
            startY: event.clientY,
            left: wrapper.offsetLeft,
            top: wrapper.offsetTop,
            moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
    };
    const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
        const current = drag.current;
        const wrapper = wrapperRef.current;
        const parent = wrapper?.offsetParent as HTMLElement | null;
        if (!current || !wrapper || !parent) return;
        const dx = event.clientX - current.startX;
        const dy = event.clientY - current.startY;
        if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        current.moved = true;
        const maxX = parent.clientWidth - wrapper.offsetWidth;
        const maxY = parent.clientHeight - wrapper.offsetHeight;
        setPosition({
            x: Math.max(0, Math.min(maxX, current.left + dx)),
            y: Math.max(0, Math.min(maxY, current.top + dy)),
        });
    };
    const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
        const moved = drag.current?.moved;
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
        // A drag is not a click: keep the panel as it was.
        if (moved) event.preventDefault();
    };

    const parentWidth = (wrapperRef.current?.offsetParent as HTMLElement | null)?.clientWidth ?? 0;
    const onRight = position ? position.x > parentWidth / 2 : false;
    const overlays: RemotePlayVoiceOverlay[] = ["off", "always", "speaking"];
    const overlayLabel = (overlay: RemotePlayVoiceOverlay): string =>
        ({
            off: _t("desktop|remote_play|overlay_off"),
            always: _t("desktop|remote_play|overlay_always"),
            speaking: _t("desktop|remote_play|overlay_speaking"),
        })[overlay];

    return (
        <div
            ref={wrapperRef}
            className={styles.applet}
            data-moved={position ? true : undefined}
            data-open={open || undefined}
            data-side={onRight ? "left" : "right"}
            style={position ? { left: position.x, top: position.y } : undefined}
            onKeyDown={(event) => {
                if (event.key === "Escape" && open) {
                    event.stopPropagation();
                    close();
                }
            }}
        >
            <button
                ref={buttonRef}
                type="button"
                className={styles.appletButton}
                aria-label={_t("desktop|remote_play|applet_label")}
                title={_t("desktop|remote_play|applet_hint")}
                aria-expanded={open}
                aria-controls={open ? panelId : undefined}
                data-warn={hint?.warn || undefined}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onClick={(event) => {
                    if (event.defaultPrevented) return;
                    setOpen(!open);
                }}
                data-testid="remote-play-applet"
            >
                <GamepadIcon width={20} height={20} aria-hidden="true" />
                {state.roundTripMs !== null && <Latency ms={state.roundTripMs} />}
                <ChevronDownIcon width={16} height={16} aria-hidden="true" className={styles.chevron} />
            </button>
            {open && (
                <div
                    ref={panelRef}
                    id={panelId}
                    className={styles.panel}
                    tabIndex={-1}
                    role="dialog"
                    aria-labelledby={titleId}
                    data-testid="remote-play-applet-panel"
                >
                    <div className={styles.panelHeader}>
                        <span className={styles.playerBadge}>
                            <GamepadIcon width={14} height={14} aria-hidden="true" />
                            {_t("desktop|remote_play|player_number", { seat: state.seat })}
                        </span>
                        <Text size="sm" weight="semibold" id={titleId} className={styles.panelTitle}>
                            {_t("desktop|remote_play|applet_title", { name: hostName })}
                        </Text>
                    </div>
                    {hint && (
                        <Text size="sm" className={hint.warn ? styles.warning : styles.muted} role="status">
                            {hint.text}
                        </Text>
                    )}

                    <Text size="xs" className={styles.muted} data-testid="remote-play-connection">
                        {state.direct
                            ? directSummary(_t, state.direct)
                            : _t("desktop|remote_play|through_call", { name: hostName })}
                    </Text>

                    <section className={styles.section} aria-label={_t("desktop|remote_play|section_input")}>
                        <Text size="xs" weight="semibold" className={styles.sectionTitle} aria-hidden="true">
                            {_t("desktop|remote_play|section_input")}
                        </Text>
                        {state.permissions && <GuestPermissions vm={vm} state={state} />}
                        {state.permissions?.controller !== false && (
                            <div className={styles.row}>
                                <GamepadIcon width={16} height={16} aria-hidden="true" />
                                <Text size="sm" className={styles.rowLabel}>
                                    {_t("desktop|remote_play|controller")}
                                </Text>
                                <Text size="sm" className={styles.muted}>
                                    {state.controllerConnected
                                        ? _t("desktop|remote_play|controller_connected")
                                        : _t("desktop|remote_play|controller_missing")}
                                </Text>
                            </div>
                        )}
                        {state.control && (
                            <div className={styles.row}>
                                <KeyboardIcon width={16} height={16} aria-hidden="true" />
                                <Text size="sm" className={styles.rowLabel}>
                                    {state.permissions?.mouse === false
                                        ? _t("desktop|remote_play|keyboard")
                                        : state.permissions?.keyboard === false
                                          ? _t("desktop|remote_play|mouse")
                                          : _t("desktop|remote_play|keyboard_mouse")}
                                </Text>
                                <button
                                    type="button"
                                    className={styles.primaryButton}
                                    onClick={() => {
                                        setOpen(false);
                                        onCapture();
                                    }}
                                >
                                    {_t("desktop|remote_play|take_control")}
                                </button>
                            </div>
                        )}
                    </section>

                    <section className={styles.section} aria-label={_t("desktop|remote_play|section_view")}>
                        <Text size="xs" weight="semibold" className={styles.sectionTitle} aria-hidden="true">
                            {_t("desktop|remote_play|section_view")}
                        </Text>
                        {stage.volumePercent !== null && (
                            <label className={styles.row}>
                                <Text as="span" size="sm" className={styles.rowLabel}>
                                    {_t("desktop|remote_play|game_volume")}
                                </Text>
                                <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    step={1}
                                    value={Math.min(100, stage.volumePercent)}
                                    className={styles.slider}
                                    onChange={(event) => stage.setVolume(Number(event.target.value))}
                                />
                            </label>
                        )}
                        <label className={styles.row}>
                            <Text as="span" size="sm" className={styles.rowLabel}>
                                {_t("desktop|remote_play|stats_toggle")}
                            </Text>
                            <input
                                type="checkbox"
                                checked={statsOverlay}
                                onChange={() => vm.toggleStatsOverlay()}
                                title={_t("desktop|remote_play|stats_toggle_hint")}
                                data-testid="remote-play-stats-toggle"
                            />
                        </label>
                        <fieldset className={styles.segmented}>
                            <legend className={styles.segmentedLegend}>
                                {_t("desktop|remote_play|voice_overlay")}
                            </legend>
                            {overlays.map((overlay) => (
                                <label key={overlay} className={styles.segment}>
                                    <input
                                        type="radio"
                                        name={`${panelId}-overlay`}
                                        checked={voiceOverlay === overlay}
                                        onChange={() => vm.setVoiceOverlay(overlay)}
                                    />
                                    <span>{overlayLabel(overlay)}</span>
                                </label>
                            ))}
                        </fieldset>
                        <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() => stage.toggleFullscreen()}
                        >
                            <CollapseIcon width={16} height={16} aria-hidden="true" />
                            {_t("desktop|remote_play|exit_fullscreen")}
                        </button>
                    </section>

                    <section className={styles.section} aria-label={_t("desktop|remote_play|section_call")}>
                        <Text size="xs" weight="semibold" className={styles.sectionTitle} aria-hidden="true">
                            {_t("desktop|remote_play|section_call")}
                        </Text>
                        <div className={styles.buttonRow}>
                            <button
                                type="button"
                                className={styles.secondaryButton}
                                aria-pressed={stage.micMuted}
                                data-on={stage.micMuted || undefined}
                                onClick={() => stage.toggleMic()}
                            >
                                {stage.micMuted ? (
                                    <MicOffSolidIcon width={16} height={16} aria-hidden="true" />
                                ) : (
                                    <MicOnSolidIcon width={16} height={16} aria-hidden="true" />
                                )}
                                {_t("desktop|remote_play|mute")}
                            </button>
                            {stage.toggleDeafened && (
                                <button
                                    type="button"
                                    className={styles.secondaryButton}
                                    aria-pressed={stage.deafened}
                                    data-on={stage.deafened || undefined}
                                    onClick={() => stage.toggleDeafened?.()}
                                >
                                    {stage.deafened ? (
                                        <HeadphonesOffSolidIcon width={16} height={16} aria-hidden="true" />
                                    ) : (
                                        <HeadphonesSolidIcon width={16} height={16} aria-hidden="true" />
                                    )}
                                    {_t("desktop|remote_play|deafen")}
                                </button>
                            )}
                        </div>
                    </section>

                    <button type="button" className={styles.dangerButton} onClick={() => vm.leaveGame()}>
                        {_t("desktop|remote_play|leave")}
                    </button>
                </div>
            )}
        </div>
    );
}
