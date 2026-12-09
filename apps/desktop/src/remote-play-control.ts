import { dialog, globalShortcut, BrowserWindow, Notification, type WebContents } from "electron";
import type { RemotePlayControlEndReason } from "shared-types";

import { _t } from "./language-helper.js";
import { STOP_ACCELERATOR, STOP_KEY_LABEL } from "./remote-play-keys.js";
import type { ActionId } from "./global-shortcuts/types.js";

/** The host's way to take back control from anywhere, even from inside a fullscreen game. */
export interface StopKey {
    /** Starts listening; resolves whether the key could be had. */
    register(onPress: () => void): Promise<boolean>;
    unregister(): void;
}

/** What taking control needs from the desktop, replaceable in tests. */
export interface ControlDeps {
    /** Asks the host, in the app's own dialog, to agree. */
    confirm(displayName: string, userId: string): Promise<boolean>;
    stopKey: StopKey | null;
    /** Shows a "Stop remote control" item in the tray menu while given a handler. */
    setTrayStop(onStop: (() => void) | null): void;
    /** Tells the host outside the app, where they may be in a game: control started or ended. */
    notify?(title: string, body: string): void;
}

/** What the gate needs of the controller manager. */
export interface ControlTarget {
    arm(): void;
    readonly isArmed: boolean;
    endControl(reason: RemotePlayControlEndReason): void;
}

const MAX_NAME = 255;

/**
 * Stands between the page and the computer's keyboard and mouse: the page may only make them after the host agreed in
 * a dialog of the desktop app's own, which a page cannot draw or answer. While someone has control, the host can take
 * it back from outside the page: with the stop key, from the tray, or by locking the screen.
 */
export class RemotePlayControlGate {
    private confirming = false;
    private generation = 0;
    private watching = false;
    /** Who the host gave control to, while they have it. */
    private controller: string | null = null;

    public constructor(
        private readonly target: ControlTarget,
        private readonly deps: ControlDeps,
    ) {}

    /** Asks the host; on their agreement, arms the keyboard and mouse and starts watching for the host to stop. */
    public async confirm(displayName: unknown, userId: unknown): Promise<boolean> {
        if (typeof displayName !== "string" || typeof userId !== "string") return false;
        if (!displayName || !userId || displayName.length > MAX_NAME || userId.length > MAX_NAME) return false;
        // One person at a time, and one question at a time.
        if (this.confirming || this.target.isArmed) return false;
        this.confirming = true;
        const generation = this.generation;
        let agreed = false;
        try {
            agreed = await this.deps.confirm(displayName, userId);
        } catch {
            agreed = false;
        } finally {
            this.confirming = false;
        }
        if (!agreed || generation !== this.generation) return false;
        this.target.arm();
        this.watch(displayName);
        return true;
    }

    private watch(displayName: string): void {
        if (this.watching) return;
        this.watching = true;
        this.controller = displayName;
        this.deps.notify?.(
            _t("remote_play|control_started_title", { name: displayName }),
            _t("remote_play|control_started_body", { stopKey: STOP_KEY_LABEL }),
        );
        this.deps.setTrayStop(() => this.end("tray"));
        void this.deps.stopKey?.register(() => this.end("stop_key")).catch(() => false);
    }

    /** The host took back control from outside the page. */
    public end(reason: RemotePlayControlEndReason): void {
        this.target.endControl(reason);
        this.stopWatching();
    }

    /** Control ended inside the page, or the page went: nothing to watch for any more. */
    public stopWatching = (): void => {
        this.generation++;
        if (!this.watching) return;
        this.watching = false;
        this.deps.setTrayStop(null);
        this.deps.stopKey?.unregister();
        this.deps.notify?.(
            _t("remote_play|control_ended_title"),
            _t("remote_play|control_ended_body", { name: this.controller ?? "" }),
        );
        this.controller = null;
    };
}

/** The stop key through Electron's own global shortcuts: Windows, and Linux on X11. */
export function nativeStopKey(): StopKey {
    let registered = false;
    return {
        register: async (onPress) => {
            registered = globalShortcut.register(STOP_ACCELERATOR, onPress);
            return registered;
        },
        unregister: () => {
            if (registered) globalShortcut.unregister(STOP_ACCELERATOR);
            registered = false;
        },
    };
}

/** The stop key through the desktop's shortcut portal, the only way to have one under Wayland. */
export function portalStopKey(appId: string): StopKey {
    let backend: { dispose(): void } | undefined;
    let generation = 0;
    return {
        register: async (onPress) => {
            const current = ++generation;
            const { PortalShortcutBackend } = await import("./global-shortcuts/PortalShortcutBackend.js");
            if (current !== generation) return false;
            // The portal names bindings by id; this one never reaches the page's own shortcut settings.
            const id = "stop_remote_control" as ActionId;
            const portal = new PortalShortcutBackend(
                (action, down) => {
                    if (action === id && down) onPress();
                },
                () => {},
                undefined,
                appId,
            );
            backend = portal;
            const [result] = await portal.configure([{ id, key: "Control+Alt+Shift+Escape", kind: "toggle" }]);
            return result?.status === "registered";
        },
        unregister: () => {
            generation++;
            backend?.dispose();
            backend = undefined;
        },
    };
}

/** The dialog the host answers to give someone control. */
export function confirmInDialog(owner: WebContents): ControlDeps["confirm"] {
    return async (displayName, userId) => {
        const window = BrowserWindow.fromWebContents(owner);
        const options: Electron.MessageBoxOptions = {
            type: "warning",
            title: _t("remote_play|control_title", { name: displayName }),
            message: _t("remote_play|control_message", { name: displayName, userId }),
            detail: _t("remote_play|control_detail", { stopKey: STOP_KEY_LABEL }),
            buttons: [_t("remote_play|control_allow"), _t("action|cancel")],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
        };
        const { response } = window
            ? await dialog.showMessageBox(window, options)
            : await dialog.showMessageBox(options);
        return response === 0;
    };
}

/** A system notification, where the system has them. */
export function systemNotify(title: string, body: string): void {
    if (!Notification.isSupported()) return;
    new Notification({ title, body }).show();
}
