import type { RemotePlayPermission } from "shared-types";
import React, {
    type CSSProperties,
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

const POINTER_PREFERENCES = ["automatic", "relative", "absolute"] as const;
type PointerPreference = (typeof POINTER_PREFERENCES)[number];
const POINTER_HOTKEY = "F8";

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

/** Maps through a centred object-fit: contain picture, excluding the bars. */
export function picturePoint(
    box: Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">,
    videoWidth: number,
    videoHeight: number,
    clientX: number,
    clientY: number,
): { x: number; y: number } | undefined {
    if (box.width <= 0 || box.height <= 0 || videoWidth <= 0 || videoHeight <= 0) return undefined;
    const scale = Math.min(box.width / videoWidth, box.height / videoHeight);
    const width = videoWidth * scale;
    const height = videoHeight * scale;
    const x = (clientX - box.left - (box.width - width) / 2) / width;
    const y = (clientY - box.top - (box.height - height) / 2) / height;
    if (x < 0 || x >= 1 || y < 0 || y >= 1) return undefined;
    return { x: Math.floor(x * 65536), y: Math.floor(y * 65536) };
}

function pointOnVideo(layer: HTMLElement, clientX: number, clientY: number): ReturnType<typeof picturePoint> {
    const parent = layer.parentElement;
    const video =
        parent?.querySelector<HTMLVideoElement>('video[data-remote-play-video="direct"]') ??
        parent?.querySelector<HTMLVideoElement>('video[data-remote-play-video="call"]');
    return video
        ? picturePoint(video.getBoundingClientRect(), video.videoWidth, video.videoHeight, clientX, clientY)
        : undefined;
}

function absolutePointer(preference: PointerPreference, cursor: Playing["cursor"]): boolean {
    if (!cursor || cursor.status === "wayland" || cursor.status === "unavailable") return false;
    return preference === "absolute" || (preference === "automatic" && cursor.status === "visible");
}

function PointerMode({
    cursor,
    preference,
    onChange,
}: {
    cursor: Playing["cursor"];
    preference: PointerPreference;
    onChange: (value: PointerPreference) => void;
}): JSX.Element | null {
    const { translate: _t } = useI18n();
    if (cursor?.status === "wayland") {
        return (
            <Text size="xs" className={styles.muted}>
                {_t("desktop|remote_play|pointer_wayland")}
            </Text>
        );
    }
    if (!cursor || cursor.status === "unavailable") return null;
    return (
        <select
            className={styles.secondaryButton}
            aria-label={_t("desktop|remote_play|pointer_mode")}
            aria-keyshortcuts={POINTER_HOTKEY}
            title={_t("desktop|remote_play|pointer_hotkey", { key: POINTER_HOTKEY })}
            value={preference}
            onChange={(event) => {
                const value = POINTER_PREFERENCES.find((mode) => mode === event.target.value);
                if (value) onChange(value);
            }}
        >
            <option value="automatic">{_t("desktop|remote_play|pointer_automatic")}</option>
            <option value="relative">{_t("desktop|remote_play|pointer_relative")}</option>
            <option value="absolute">{_t("desktop|remote_play|pointer_absolute")}</option>
        </select>
    );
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
            data-remote-play-video="direct"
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
    const [preference, setPreference] = useState<PointerPreference>("automatic");
    // Without the mouse the pointer has no mode: only the keyboard goes to the game.
    const mouseGranted = state.permissions?.mouse !== false;
    const absolute = mouseGranted && absolutePointer(preference, state.cursor);
    const modeControl = mouseGranted ? (
        <PointerMode cursor={state.cursor} preference={preference} onChange={setPreference} />
    ) : null;
    const cyclePreference = useCallback(() => {
        setPreference(
            (mode) => POINTER_PREFERENCES[(POINTER_PREFERENCES.indexOf(mode) + 1) % POINTER_PREFERENCES.length],
        );
    }, []);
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
                    absolute={absolute}
                    cursor={state.cursor}
                    cyclePreference={cyclePreference}
                />
            )}
            {stage?.session ? (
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
                        modeControl={modeControl}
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
                    {state.control && modeControl}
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
                            className={styles.primaryButton}
                            onClick={() => stage.openSession()}
                            data-testid="remote-play-open-session"
                        >
                            <ExpandIcon width={16} height={16} aria-hidden="true" />
                            {_t("desktop|remote_play|back_to_game")}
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

/**
 * The permissions granted by the host and the guest's local clipboard switch. The game's menu has a row for each input
 * already, so it leaves the list of granted permissions out.
 */
function GuestPermissions({
    vm,
    state,
    listGranted = true,
}: {
    vm: RemotePlayViewModel;
    state: Playing;
    listGranted?: boolean;
}): JSX.Element | null {
    const { translate: _t } = useI18n();
    const permissions = state.permissions;
    if (!permissions) return null;
    const labels = permissionLabels(_t);
    const granted = (Object.keys(labels) as RemotePlayPermission[]).filter((permission) => permissions[permission]);
    return (
        <>
            {listGranted && granted.length > 0 && (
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
    /** Whether the host lets keys through. */
    keyboard: boolean;
    /** Whether the host lets the mouse through; without it, only the keyboard is taken. */
    mouse: boolean;
    /** Whether the pointer goes to where it is over the picture, rather than by how far it moves. */
    absolute: boolean;
    cursor: Playing["cursor"];
    cyclePreference: () => void;
}

/**
 * The layer over the game that takes this device's keyboard and mouse, and sends them to the sharer instead of this
 * app. Moving by how far the mouse moves locks the pointer to the layer; going to where the pointer is over the picture,
 * or taking only the keyboard, keeps the focus on it instead. Escape gives them back; while the game is fullscreen and
 * the keyboard is locked to it, a tap of Escape goes to the game and holding it gives them back.
 */
function ControlCapture({
    layerRef,
    vm,
    hostName,
    captured,
    fullscreen,
    keyboard: keyboardGranted,
    mouse,
    absolute,
    cursor,
    cyclePreference,
}: ControlCaptureProps): JSX.Element {
    const { translate: _t } = useI18n();
    const [locked, setLocked] = useState(false);
    const [keyboardLocked, setKeyboardLocked] = useState(false);
    const [toast, setToast] = useState(false);
    const hintId = useId();
    // Capturing by focus rather than by the pointer lock.
    const focused = absolute || !mouse;
    const active = locked || (captured && focused);
    const mode = useRef(focused);
    const requesting = useRef<symbol | undefined>(undefined);
    const wasLocked = useRef(false);
    const canSwitch = mouse && (cursor?.status === "visible" || cursor?.status === "hidden");

    const requestLock = useCallback(
        async (layer: HTMLButtonElement): Promise<void> => {
            if (requesting.current || !layer.isConnected) return;
            const request = Symbol();
            requesting.current = request;
            try {
                try {
                    // Games want raw relative movement when the browser supports it.
                    await layer.requestPointerLock({ unadjustedMovement: true });
                } catch {
                    if (layer.isConnected && !mode.current && requesting.current === request) {
                        await layer.requestPointerLock();
                    }
                }
            } catch {
                // A browser may require another click before locking again after Escape.
                if (layer.isConnected && !mode.current && requesting.current === request) vm.setControlCaptured(false);
            } finally {
                if (requesting.current === request) requesting.current = undefined;
            }
        },
        [vm],
    );

    // The pointer lock is what capturing is when moving by how far the mouse moves: follow it, and give it up when
    // this layer goes.
    useEffect(() => {
        const layer = layerRef.current;
        const doc = layer?.ownerDocument;
        if (!layer || !doc) return;
        const onChange = (): void => {
            const isLocked = doc.pointerLockElement === layer;
            if (isLocked) requesting.current = undefined;
            if (isLocked && mode.current) {
                doc.exitPointerLock();
                return;
            }
            setLocked(isLocked);
            if (isLocked || (wasLocked.current && !mode.current)) vm.setControlCaptured(isLocked);
            wasLocked.current = isLocked;
        };
        doc.addEventListener("pointerlockchange", onChange);
        return () => {
            doc.removeEventListener("pointerlockchange", onChange);
            if (doc.pointerLockElement === layer) doc.exitPointerLock();
            vm.setControlCaptured(false);
        };
    }, [vm, layerRef]);

    // Follows a switch of pointer mode, and the game letting go by itself, say when the window lost focus.
    const wasCaptured = useRef(false);
    useEffect(() => {
        const layer = layerRef.current;
        if (!layer) return;
        const switched = mode.current !== focused;
        mode.current = focused;
        if (switched) {
            vm.controlPoint(undefined);
            if (focused) requesting.current = undefined;
            delete layer.dataset.inPicture;
            if (!focused && captured) void requestLock(layer);
        }
        const doc = layer.ownerDocument;
        if ((focused || (wasCaptured.current && !captured)) && doc.pointerLockElement === layer) {
            doc.exitPointerLock();
        }
        wasCaptured.current = captured;
    }, [focused, captured, layerRef, requestLock, vm]);

    // In fullscreen, ask for the keyboard too, so Escape and system shortcuts reach the game.
    useEffect(() => {
        const layer = layerRef.current;
        const keyboard = keyboardOf(layer?.ownerDocument.defaultView ?? null);
        if (!active || !fullscreen || !keyboard || !keyboardGranted) {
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
    }, [active, fullscreen, layerRef, keyboardGranted]);

    useEffect(() => {
        if (!active) return;
        setToast(true);
        const timer = setTimeout(() => setToast(false), CAPTURED_TOAST_MS);
        return () => clearTimeout(timer);
    }, [active]);

    // While captured, every key and mouse event the host allows belongs to the game, not to this app's shortcuts.
    useEffect(() => {
        const layer = layerRef.current;
        const doc = layer?.ownerDocument;
        if (!active || !layer || !doc) return;
        let escapeTimer: ReturnType<typeof setTimeout> | undefined;
        let escapeDown = false;
        // The lock or focus can go before this listener does: input after that is this app's again.
        const held = (): boolean => (focused ? doc.activeElement === layer : doc.pointerLockElement === layer);
        const release = (): void => {
            if (focused) vm.setControlCaptured(false);
            else doc.exitPointerLock();
        };
        const nodeClass = doc.defaultView?.Node;
        const locate = (event: MouseEvent): ReturnType<typeof picturePoint> =>
            nodeClass && event.target instanceof nodeClass && layer.contains(event.target)
                ? pointOnVideo(layer, event.clientX, event.clientY)
                : undefined;
        const updatePoint = (point: ReturnType<typeof picturePoint>): void => {
            if (point) layer.dataset.inPicture = "true";
            else delete layer.dataset.inPicture;
            vm.controlPoint(point);
        };
        const onKey = (event: KeyboardEvent): void => {
            if (!held()) return;
            const down = event.type === "keydown";
            if (canSwitch && event.code === POINTER_HOTKEY) {
                event.preventDefault();
                event.stopPropagation();
                if (down && !event.repeat) cyclePreference();
                return;
            }
            if (event.code === "Escape") {
                // With the pointer locked, the browser gives it back on Escape itself, unless the keyboard is locked.
                if (!keyboardLocked) {
                    if (focused) {
                        event.preventDefault();
                        event.stopPropagation();
                        if (down) release();
                    }
                    return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (down && !event.repeat) {
                    escapeDown = true;
                    escapeTimer = setTimeout(() => {
                        escapeDown = false;
                        release();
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
            if (!keyboardGranted) return;
            event.preventDefault();
            event.stopPropagation();
            if (down && event.repeat) return;
            vm.controlKey(event.code, down);
        };
        const onMouse = (event: MouseEvent): void => {
            if (!mouse || !held()) return;
            const up = event.type === "mouseup";
            if (absolute) {
                const point = locate(event);
                updatePoint(point);
                if (!point && !up) return;
            }
            event.preventDefault();
            if (event.type === "mousemove") {
                if (!absolute) vm.controlMove(event.movementX, event.movementY);
            } else {
                vm.controlButton(event.button, !up);
            }
        };
        const onWheel = (event: WheelEvent): void => {
            if (!mouse || !held()) return;
            if (absolute) {
                const point = locate(event);
                if (!point) return;
                updatePoint(point);
            }
            event.preventDefault();
            vm.controlWheel(event.deltaX, event.deltaY, event.deltaMode);
        };
        const prevent = (event: MouseEvent): void => {
            if (mouse && held() && (!absolute || locate(event))) event.preventDefault();
        };
        const leave = (): void => {
            if (absolute) updatePoint(undefined);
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
        layer.addEventListener("mouseleave", leave);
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
            layer.removeEventListener("mouseleave", leave);
            delete layer.dataset.inPicture;
        };
    }, [active, focused, absolute, mouse, keyboardGranted, keyboardLocked, canSwitch, cyclePreference, vm, layerRef]);

    const shape = absolute && cursor?.status === "visible" ? cursor.shape : undefined;
    const release = keyboardLocked ? _t("desktop|remote_play|release_hold_esc") : _t("desktop|remote_play|release_esc");
    return (
        <>
            <button
                ref={layerRef}
                type="button"
                className={styles.captureLayer}
                data-captured={active || undefined}
                data-pointer={mouse || undefined}
                data-absolute={absolute || undefined}
                aria-keyshortcuts={canSwitch ? POINTER_HOTKEY : undefined}
                style={
                    shape
                        ? ({
                              "--remote-play-cursor": `url("data:image/png;base64,${shape.png}") ${shape.x} ${shape.y}, auto`,
                          } as CSSProperties)
                        : undefined
                }
                aria-label={
                    active
                        ? _t("desktop|remote_play|captured_toast", { name: hostName })
                        : _t("desktop|remote_play|capture_prompt", { name: hostName })
                }
                aria-describedby={hintId}
                onBlur={() => {
                    if (focused && captured) vm.setControlCaptured(false);
                }}
                onClick={(event) => {
                    if (active) return;
                    const layer = event.currentTarget;
                    layer.focus();
                    if (focused) {
                        vm.setControlCaptured(true);
                        if (absolute && event.detail) {
                            const point = pointOnVideo(layer, event.clientX, event.clientY);
                            vm.controlPoint(point);
                            if (point) layer.dataset.inPicture = "true";
                        }
                    } else {
                        void requestLock(layer);
                    }
                }}
                data-testid="remote-play-capture"
            >
                {!active && (
                    <span className={styles.capturePrompt} aria-hidden="true">
                        <KeyboardIcon width={24} height={24} aria-hidden="true" />
                        <Text as="span" size="md" weight="semibold">
                            {_t("desktop|remote_play|capture_prompt", { name: hostName })}
                        </Text>
                    </span>
                )}
                <span id={hintId} className={active ? styles.visuallyHidden : styles.captureHint} aria-hidden="true">
                    {mouse ? _t("desktop|remote_play|capture_hint") : _t("desktop|remote_play|capture_keyboard_hint")}
                </span>
            </button>
            {active && (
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
    modeControl: JSX.Element | null;
}

/** Moving the applet less than this is a click, not a drag. */
const DRAG_THRESHOLD_PX = 4;

/**
 * The fullscreen game's controls, folded into a small button that can be dragged out of the game's way: the
 * input, the connection, the view, the call and stopping.
 */
function PlayApplet({
    vm,
    state,
    hostName,
    stage,
    hint,
    voiceOverlay,
    onCapture,
    modeControl,
}: PlayAppletProps): JSX.Element {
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
                        {state.permissions && <GuestPermissions vm={vm} state={state} listGranted={false} />}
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
                        {state.control && modeControl}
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
                                role="switch"
                                aria-checked={statsOverlay}
                                className={styles.switch}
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
                        <label className={styles.row}>
                            <Text as="span" size="sm" className={styles.rowLabel}>
                                {_t("desktop|remote_play|fullscreen")}
                            </Text>
                            <input
                                type="checkbox"
                                role="switch"
                                aria-checked={stage.fullscreen}
                                className={styles.switch}
                                checked={stage.fullscreen}
                                onChange={() => stage.toggleFullscreen()}
                                data-testid="remote-play-fullscreen"
                            />
                        </label>
                        <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() => stage.showCall()}
                            data-testid="remote-play-show-call"
                        >
                            <CollapseIcon width={16} height={16} aria-hidden="true" />
                            {_t("desktop|remote_play|show_call")}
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

                    <button
                        type="button"
                        className={styles.dangerButton}
                        onClick={() => {
                            vm.leaveGame();
                            // The session ends with the game: back to the call as it was.
                            stage.closeSession();
                        }}
                        data-testid="remote-play-leave"
                    >
                        {_t("desktop|remote_play|leave")}
                    </button>
                </div>
            )}
        </div>
    );
}
