/*
Copyright 2024 New Vector Ltd.
Copyright 2018, 2019 , 2021 New Vector Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// This file is compiled to CommonJS rather than ESM otherwise the browser chokes on the import statement.

import { ipcRenderer, contextBridge, webUtils, type IpcRendererEvent } from "electron";
import type { ConfigOptions } from "./config.js" with { "resolution-mode": "import" };
import type {
    DesktopActivitiesApi,
    DesktopActivitiesState,
    DesktopAudioApi,
    DirectShareApi,
    DesktopAudioPacket,
    HomeserverFetchRequest,
    HomeserverFetchResponse,
    RemotePlayClipboardApi,
    RemotePlayClipboardValue,
    RemotePlayPadApi,
    RemotePlayPadEvent,
    RemotePlayPadType,
    SiteViewApi,
    SiteViewEvent,
    X509Api,
} from "shared-types" with { "resolution-mode": "import" };

import type { LastScreenForPage, PictureClick, PictureTarget } from "./last-screen.js" with {
    "resolution-mode": "import",
};
import type { ShortcutConfiguration, ShortcutEvent, ShortcutResult } from "./global-shortcuts/types.js" with {
    "resolution-mode": "import",
};

// Expose only expected IPC wrapper APIs to the renderer process to avoid
// handing out generalised messaging access.

const CHANNELS = [
    "app_onAction",
    "aether:update-state",
    "before-quit",
    "quit-ready",
    "check_updates",
    "install_update",
    "ipcCall",
    "ipcReply",
    "loudNotification",
    "preferences",
    "seshat",
    "seshatReply",
    "setBadgeCount",
    "update-downloaded",
    "userDownloadCompleted",
    "userDownloadAction",
    "openDesktopCapturerSourcePicker",
    "openMatrixLink",
    "userAccessToken",
    "homeserverUrl",
    "serverSupportedVersions",
    "showToast",
];

/** What covers the page until the app has drawn its first screen, or `null` once it is not wanted any more. */
let lastScreen: HTMLElement | null | undefined;

/** What can be clicked in the picture, and the clicks on it that the app is still to get. */
let targets: PictureTarget[] = [];
let clicks: PictureClick[] = [];

/**
 * Puts text in the message box of the open room, or if it was typed after a click on a room or server, of that one.
 * `opening` says whether that was just opened.
 */
type OnTyped = (text: string, clickedId?: string, opening?: boolean) => void;

/** Whether the app has drawn its first screen. */
let appReady = false;
/** The room or server that a click on the picture opened, until its room is drawn. */
let openingId: string | undefined;

/** Someone who clicked longer ago than this has likely given up on it, so the app should not do it out of nowhere. */
const MAX_CLICK_AGE_MS = 5000;

/** Takes what is typed while the page cannot, because the app is not there yet. */
let typingField: HTMLTextAreaElement | undefined;

/** What the typing field had in it, and when the key for it was pressed, which the page may only get to see later. */
let typing: { at: number; text: string }[] = [];

/** What the app gave the focus to in the meantime. */
let focusedByApp: HTMLElement | undefined;

/** Take the last screen away. */
function removeLastScreen(): void {
    lastScreen?.remove();
    lastScreen = null;
}

/** Take the typing field away. Returns what was typed. */
function removeTypingField(): string {
    const field = typingField;
    typingField = undefined;
    if (!field) return "";
    const hadFocus = document.activeElement === field;
    field.remove();
    if (hadFocus && focusedByApp) {
        focusedByApp.focus({ preventScroll: true });
        // The caret of a message box goes to its start with that, before the draft.
        if (focusedByApp.isContentEditable) {
            window.getSelection()?.selectAllChildren(focusedByApp);
            window.getSelection()?.collapseToEnd();
        }
    }
    focusedByApp = undefined;
    return field.value;
}

const CLICKABLE =
    "button, a[href], input, textarea, [role=button], [role=treeitem], [role=option], [role=tab], [role=link], " +
    "[contenteditable=true], [data-opens]";

/** What begins the description of something that opens a room or server, with its ID after it. */
const OPENS = "opens ";

/**
 * Say what an element is, in the same way for the same thing in another session, wherever it is by then. Rooms and
 * servers go by their ID: their names and places change, and two can have the same. Anything else also goes by the open
 * room, as it may act on that: the page's address names it, whatever the room shows, and so does its timeline.
 */
function describeElement(element: HTMLElement): string {
    if (element.dataset.opens) return OPENS + element.dataset.opens;
    const owner = element.closest<HTMLElement>("[data-opens], [data-event-id]");
    return JSON.stringify([
        element.tagName,
        element.getAttribute("role"),
        element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 100),
        owner?.dataset.opens ?? owner?.dataset.eventId,
        document.querySelector<HTMLElement>("main[data-room-id]")?.dataset.roomId,
        location.hash.split("?")[0],
    ]);
}

/** Whether a click in the middle of an element reaches it, rather than something over it. */
function isReachable(element: HTMLElement): boolean {
    const { left, top, width, height } = element.getBoundingClientRect();
    return !!width && element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/** Everything that can be clicked in the page as it is now, to be kept with a picture of it. */
function pictureTargets(): PictureTarget[] {
    const scale = window.devicePixelRatio;
    return [...document.querySelectorAll<HTMLElement>(CLICKABLE)].filter(isReachable).map((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return [left * scale, top * scale, width * scale, height * scale, describeElement(element)];
    });
}

/** What was at this place of the picture: the innermost of the things there. */
function targetAt({ x, y }: PictureClick): string | undefined {
    let found: PictureTarget | undefined;
    for (const target of targets) {
        const [left, top, width, height] = target;
        if (x < left || y < top || x >= left + width || y >= top + height) continue;
        if (!found || width * height <= found[2] * found[3]) found = target;
    }
    return found?.[4];
}

/** Find what was in the picture in the page, unless it is gone, covered, or could be one of several things. */
function findTarget(what: string): HTMLElement | undefined {
    // The picture itself can still be over the page.
    if (lastScreen) lastScreen.style.pointerEvents = "none";
    try {
        return findInPage(what);
    } finally {
        if (lastScreen) lastScreen.style.pointerEvents = "";
    }
}

function findInPage(what: string): HTMLElement | undefined {
    const found = [...document.querySelectorAll<HTMLElement>(CLICKABLE)].filter(
        (element) => describeElement(element) === what,
    );
    // The same room can be in the list twice, and opens the same from either.
    if (found.length > 1 && !what.startsWith(OPENS)) return undefined;
    return found.find(isReachable);
}

/** Click on an element as a mouse does. */
function press(element: HTMLElement): void {
    const { left, top, width, height } = element.getBoundingClientRect();
    const place = { clientX: left + width / 2, clientY: top + height / 2 };
    const event = { bubbles: true, cancelable: true, composed: true, button: 0, detail: 1, ...place };
    const pointer = { ...event, detail: 0, pointerType: "mouse", isPrimary: true };
    element.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
    const focuses = element.dispatchEvent(new MouseEvent("mousedown", { ...event, buttons: 1 }));
    // Without the outline for people who use the keyboard, as with a real click.
    if (focuses) element.focus({ preventScroll: true, focusVisible: false });
    element.dispatchEvent(new PointerEvent("pointerup", pointer));
    element.dispatchEvent(new MouseEvent("mouseup", event));
    element.dispatchEvent(new MouseEvent("click", event));
}

/** Click what was clicked in the picture. Returns it if it is there. */
function pressTarget(what: string, click: PictureClick): HTMLElement | undefined {
    if (Date.now() - click.at > MAX_CLICK_AGE_MS) return undefined;
    const element = findTarget(what);
    if (element) press(element);
    return element;
}

/** Someone clicked on the picture, or on the launcher's cover, which can be there a little longer. */
function pictureClicked(click: PictureClick): void {
    if (!appReady) {
        clicks.push(click);
        return;
    }
    const what = targetAt(click);
    if (what) pressTarget(what, click);
}

/**
 * Give the app what was typed and clicked before it was there. Only the last click is carried out, as when someone
 * changes their mind, or clicks again because nothing happened. Text is for what was clicked before it was typed: a room
 * gets it even if it is not the one that opens in the end, and text whose place is not known any more is left out
 * rather than put in another room's message box.
 *
 * Returns whether that opens another room than the one that is there. What is typed until that is drawn is for it too:
 * see {@link handOverRest}.
 */
function handOver(onTyped: OnTyped): boolean {
    let opens = false;
    const text = removeTypingField();
    /** How much of the text was there at a time. What was changed since counts from the change on. */
    const lengthAt = (time: number): number => {
        const before = [...typing].reverse().find(({ at }) => at <= time)?.text ?? "";
        let length = 0;
        while (length < before.length && before[length] === text[length]) length++;
        return length;
    };
    // A click on nothing in particular does nothing in the app either.
    const steps = clicks.flatMap((click) => {
        const what = targetAt(click);
        return what ? [{ click, what }] : [];
    });
    clicks = [];

    let from = steps.length > 0 ? lengthAt(steps[0].click.at) : text.length;
    if (from > 0) onTyped(text.slice(0, from));
    steps.forEach(({ click, what }, i) => {
        const next = steps[i + 1];
        const openRoomId = document.querySelector<HTMLElement>("main[data-room-id]")?.dataset.roomId;
        const pressed = next ? undefined : pressTarget(what, click);
        opens = !!pressed && what.startsWith(OPENS) && what.slice(OPENS.length) !== openRoomId;
        const to = next ? Math.max(from, lengthAt(next.click.at)) : text.length;
        const typed = text.slice(from, to);
        from = to;
        if (opens) openingId = what.slice(OPENS.length);
        // Also without any text yet, so that the app knows which room a server opened.
        if (what.startsWith(OPENS) && (typed || opens)) onTyped(typed, what.slice(OPENS.length), !!pressed);
        if (!typed) return;
        if (pressed?.matches("input, textarea, [contenteditable=true]") && document.activeElement === pressed)
            document.execCommand("insertText", false, typed);
    });
    typing = [];
    if (opens) {
        // The room has no message box yet, which would lose the next keys.
        focusedByApp = document.activeElement as HTMLElement;
        catchTyping();
    }
    return opens;
}

/** Give the app what was typed since {@link handOver} for the room that was opening then. */
function handOverRest(onTyped: OnTyped): void {
    if (openingId === undefined) return;
    const id = openingId;
    openingId = undefined;
    const text = removeTypingField();
    typing = [];
    if (text) onTyped(text, id, false);
}

/** Resolves once the page has a body. */
async function bodyReady(): Promise<void> {
    if (document.body) return;
    await new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
            if (!document.body) return;
            observer.disconnect();
            resolve();
        });
        observer.observe(document, { childList: true, subtree: true });
    });
}

/**
 * Keep what is typed while a picture shows a message box that is not there yet. A text field that is not visible takes
 * it, so accents and other ways to compose text work, and holds on to the focus until the app has the text.
 */
function catchTyping(): void {
    const field = document.createElement("textarea");
    field.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none";
    let pressedAt = 0;
    field.addEventListener("keydown", (event) => {
        pressedAt = event.timeStamp;
        // Shortcuts are for the app. Typing is not: the app would move the focus to its own message box.
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        event.stopPropagation();
        // The text is not sent before the person sees it in the message box.
        if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") event.preventDefault();
    });
    field.addEventListener("input", () => {
        typing.push({ at: performance.timeOrigin + pressedAt, text: field.value });
    });
    field.addEventListener("blur", ({ relatedTarget }) => {
        // Without a target the window lost the focus, and the field gets it back with the window. Once the picture is
        // gone, the person sees what they give the focus to.
        if (!relatedTarget || typingField !== field || lastScreen === null) return;
        focusedByApp = relatedTarget as HTMLElement;
        // Right here rather than in a later task: the page is busy, and the next keys would reach the app first.
        field.focus({ preventScroll: true });
    });
    typingField = field;
    document.body.append(field);
    field.focus({ preventScroll: true });
}

/**
 * Draw the last screen of the session before over the page, which has nothing to show while the app starts. It is one
 * picture, so it also keeps clicks from reaching the loading screen under it. The app gets the last of them once it is
 * there. See last-screen.ts.
 */
async function drawLastScreen(): Promise<void> {
    const last: LastScreenForPage | undefined = await ipcRenderer.invoke("last-screen");
    if (!last) return;
    targets = last.targets;
    last.clicks.forEach(pictureClicked);
    const { picture } = last;
    if (!picture) {
        await bodyReady();
        if (lastScreen !== null && !appReady) catchTyping();
        return;
    }
    const bitmap = decodeLastScreen(picture as Uint8Array<ArrayBuffer>);
    if (!bitmap) return;
    // An image rather than a canvas, which waits for the graphics process: that is busy at this point of a start.
    const image = new Image();
    const url = URL.createObjectURL(bitmap);
    image.src = url;
    await image.decode().finally(() => URL.revokeObjectURL(url));
    await bodyReady();
    if (lastScreen === null || appReady) return;

    lastScreen = document.createElement("div");
    lastScreen.setAttribute("aria-hidden", "true");
    lastScreen.style.cssText = "position:fixed;inset:0;overflow:hidden;z-index:2147483647;background:#05060c";
    // One pixel of the picture for each pixel of the screen, whatever the zoom.
    image.style.cssText = `position:absolute;left:0;top:0;width:${image.naturalWidth / window.devicePixelRatio}px`;
    lastScreen.addEventListener("click", ({ isTrusted, clientX, clientY, timeStamp }) => {
        const scale = window.devicePixelRatio;
        const at = performance.timeOrigin + timeStamp;
        if (isTrusted) pictureClicked({ x: clientX * scale, y: clientY * scale, at });
    });
    lastScreen.append(image);
    document.body.append(lastScreen);
    catchTyping();
    requestAnimationFrame(() => setTimeout(() => ipcRenderer.send("last-screen-drawn"), 0));
}

/** Turn a picture in the form that encodePicture in last-screen.ts makes into a BMP, whose pixels are the same. */
function decodeLastScreen(picture: Uint8Array<ArrayBuffer>): Blob | undefined {
    const input = new Uint32Array(
        picture.byteOffset % 4 === 0 ? picture.buffer : picture.slice().buffer,
        picture.byteOffset % 4 === 0 ? picture.byteOffset : 0,
        picture.byteLength >> 2,
    );
    const [, width, height] = input;
    const output = new Uint32Array(width * height);
    for (let from = 6, to = 0; to < output.length;) {
        const count = input[from] & 0x7fffffff;
        if (!count || count > output.length - to) return undefined;
        if (input[from] >>> 31) {
            output.fill(input[from + 1], to, to + count);
            from += 2;
        } else {
            output.set(input.subarray(from + 1, from + 1 + count), to);
            from += 1 + count;
        }
        to += count;
    }
    const header = new DataView(new ArrayBuffer(54));
    header.setUint16(0, 0x424d); // "BM"
    header.setUint32(2, 54 + output.byteLength, true);
    header.setUint32(10, 54, true); // where the pixels start
    header.setUint32(14, 40, true); // the size of the rest of the header
    header.setInt32(18, width, true);
    header.setInt32(22, -height, true); // negative: the first row is the top one
    header.setUint16(26, 1, true);
    header.setUint16(28, 32, true); // bits of a pixel
    return new Blob([header, output], { type: "image/bmp" });
}

// What was typed stays for the app, which may only be late.
ipcRenderer.on("last-screen-over", removeLastScreen);
ipcRenderer.on("last-screen-clicked", (_event, click: PictureClick) => pictureClicked(click));
drawLastScreen().catch((e) => console.warn("Could not draw the last screen", e));

contextBridge.exposeInMainWorld("electron", {
    on(channel: string, listener: (event: IpcRendererEvent, ...args: any[]) => void): void {
        if (!CHANNELS.includes(channel)) {
            console.error(`Unknown IPC channel ${channel} ignored`);
            return;
        }
        ipcRenderer.on(channel, listener);
    },
    send(channel: string, ...args: any[]): void {
        if (!CHANNELS.includes(channel)) {
            console.error(`Unknown IPC channel ${channel} ignored`);
            return;
        }
        ipcRenderer.send(channel, ...args);
    },

    async initialise(): Promise<{
        protocol: string;
        sessionId: string;
        config: ConfigOptions;
        supportedSettings: Record<string, boolean>;
        /**
         * Do we need to render badge overlays for new notifications?
         */
        supportsBadgeOverlay: boolean;
    }> {
        ipcRenderer.emit("initialise");
        const [{ protocol, sessionId }, config, supportedSettings] = await Promise.all([
            ipcRenderer.invoke("getProtocol"),
            ipcRenderer.invoke("getConfig"),
            ipcRenderer.invoke("getSupportedSettings"),
        ]);
        return { protocol, sessionId, config, supportedSettings, supportsBadgeOverlay: process.platform === "win32" };
    },

    async setSettingValue(settingName: string, value: any): Promise<void> {
        return ipcRenderer.invoke("setSettingValue", settingName, value);
    },
    async getSettingValue(settingName: string): Promise<any> {
        return ipcRenderer.invoke("getSettingValue", settingName);
    },
    /**
     * The app drew its first screen: hand over what the person did until then. Returns whether that opens another room,
     * which the app draws before it calls appContentShown, so that the picture stays until it is there.
     */
    appReady(onTyped: OnTyped): boolean {
        if (appReady) return false;
        appReady = true;
        return handOver(onTyped);
    },
    /** The page has its first screen: hand over what was typed since appReady, and tell the host to show the window. */
    appContentShown(onTyped?: OnTyped): void {
        if (onTyped) handOverRest(onTyped);
        removeLastScreen();
        ipcRenderer.send("app-content-shown");
    },
    /** For the host, which keeps them with the picture of the page. */
    pictureTargets,

    desktopAudio:
        process.platform === "win32" || process.platform === "linux"
            ? ({
                  prepare: (audio: boolean) => ipcRenderer.invoke("aether:desktop-audio-prepare", audio),
                  start: (sessionId: string) => ipcRenderer.invoke("aether:desktop-audio-start", sessionId),
                  stop: (sessionId: string) => ipcRenderer.invoke("aether:desktop-audio-stop", sessionId),
                  onData: (listener: (packet: DesktopAudioPacket) => void) => {
                      const handler = (_event: IpcRendererEvent, packet: DesktopAudioPacket): void => listener(packet);
                      ipcRenderer.on("aether:desktop-audio-data", handler);
                      return () => ipcRenderer.removeListener("aether:desktop-audio-data", handler);
                  },
              } satisfies DesktopAudioApi)
            : undefined,

    // Virtual controllers for remote play, on Linux and Windows; the status explains anything else.
    remotePlay: {
        clipboard: {
            setAccess: (id, role) => ipcRenderer.send("aether:remote-play-clipboard-access", id, role),
            read: (id) => ipcRenderer.invoke("aether:remote-play-read-clipboard", id),
            write: (id, text) => ipcRenderer.invoke("aether:remote-play-write-clipboard", id, text),
            onChange: (listener) => {
                const handler = (_event: IpcRendererEvent, id: string, value: RemotePlayClipboardValue): void =>
                    listener(id, value);
                ipcRenderer.on("aether:remote-play-clipboard-changed", handler);
                return () => ipcRenderer.removeListener("aether:remote-play-clipboard-changed", handler);
            },
        } satisfies RemotePlayClipboardApi,
        status: () => ipcRenderer.invoke("aether:remote-play-status"),
        open: (seat: number, id: number, padType?: RemotePlayPadType) =>
            ipcRenderer.send("aether:remote-play-pad", "open", seat, id, padType),
        apply: (seat: number, state: Uint8Array) => ipcRenderer.send("aether:remote-play-pad", "apply", seat, state),
        close: (seat: number) => ipcRenderer.send("aether:remote-play-pad", "close", seat),
        renew: () => ipcRenderer.send("aether:remote-play-pad", "renew"),
        onEvent: (listener: (event: RemotePlayPadEvent) => void) => {
            const handler = (_event: IpcRendererEvent, event: RemotePlayPadEvent): void => listener(event);
            ipcRenderer.on("aether:remote-play-event", handler);
            return () => ipcRenderer.removeListener("aether:remote-play-event", handler);
        },
        installDriver: () => ipcRenderer.invoke("aether:remote-play-install-driver"),
        confirmControl: (displayName: string, userId: string) =>
            ipcRenderer.invoke("aether:remote-play-confirm-control", displayName, userId),
        openDesk: (id: number) => ipcRenderer.send("aether:remote-play-pad", "desk-open", id),
        applyDesk: (frame: Uint8Array) => ipcRenderer.send("aether:remote-play-pad", "desk-apply", frame),
        closeDesk: () => ipcRenderer.send("aether:remote-play-pad", "desk-close"),
    } satisfies RemotePlayPadApi,

    siteView: {
        open: (url: string) => ipcRenderer.invoke("aether:site-open", url),
        setBounds: (bounds) => ipcRenderer.send("aether:site-bounds", bounds),
        command: (command) => ipcRenderer.send("aether:site-command", command),
        goBack: () => ipcRenderer.send("aether:site-back"),
        close: () => ipcRenderer.send("aether:site-close"),
        onEvent: (listener: (event: SiteViewEvent) => void) => {
            const handler = (_event: IpcRendererEvent, event: SiteViewEvent): void => listener(event);
            ipcRenderer.on("aether:site-event", handler);
            return () => ipcRenderer.removeListener("aether:site-event", handler);
        },
    } satisfies SiteViewApi,

    activities: {
        configure: (config) => ipcRenderer.invoke("aether:activities-configure", config),
        getState: () => ipcRenderer.invoke("aether:activities-get-state"),
        onState: (listener) => {
            const handler = (_event: IpcRendererEvent, state: DesktopActivitiesState): void => listener(state);
            ipcRenderer.on("aether:activities-state", handler);
            return () => ipcRenderer.removeListener("aether:activities-state", handler);
        },
        searchGames: (query, limit) => ipcRenderer.invoke("aether:activities-search", query, limit),
        gameIcon: (game) => ipcRenderer.invoke("aether:activities-icon", game),
        gameCover: (game) => ipcRenderer.invoke("aether:activities-cover", game),
        prepareStream: (pid) => ipcRenderer.invoke("aether:activities-prepare-stream", pid),
        cancelStream: () => ipcRenderer.invoke("aether:activities-cancel-stream"),
    } satisfies DesktopActivitiesApi,

    globalShortcuts: {
        configure: (configuration: ShortcutConfiguration): Promise<ShortcutResult> =>
            ipcRenderer.invoke("aether:configure-global-shortcuts", configuration),
        onEvent: (listener: (event: ShortcutEvent) => void): (() => void) => {
            const handler = (_event: IpcRendererEvent, event: ShortcutEvent): void => listener(event);
            ipcRenderer.on("aether:global-shortcut", handler);
            return () => ipcRenderer.removeListener("aether:global-shortcut", handler);
        },
    },

    // Files shared directly with other people. Paths are only ever taken from File objects the user gave the page,
    // here rather than in the page, so the page cannot ask for any other file.
    directShare: {
        addFiles: (files: File[]) =>
            ipcRenderer.invoke(
                "aether:direct-share-add",
                files.map((file) => webUtils.getPathForFile(file) || null),
            ),
        classify: (files: File[]) =>
            ipcRenderer.invoke(
                "aether:direct-share-classify",
                files.map((file) => webUtils.getPathForFile(file) || null),
            ),
        pickFolder: () => ipcRenderer.invoke("aether:direct-share-pick-folder"),
        hash: (id: string, pieceSize: number) => ipcRenderer.invoke("aether:direct-share-hash", id, pieceSize),
        onHashProgress: (listener: (id: string, done: number) => void) => {
            const handler = (_event: IpcRendererEvent, id: string, done: number): void => listener(id, done);
            ipcRenderer.on("aether:direct-share-hash-progress", handler);
            return () => ipcRenderer.removeListener("aether:direct-share-hash-progress", handler);
        },
        read: (id: string, offset: number, length: number) =>
            ipcRenderer.invoke("aether:direct-share-read", id, offset, length),
        createDownload: (name, kind, files) =>
            ipcRenderer.invoke("aether:direct-share-create-download", name, kind, files),
        write: (id: string, offset: number, data: Uint8Array) =>
            ipcRenderer.invoke("aether:direct-share-write", id, offset, data),
        verify: (id: string, pieceSize: number, hashes: Uint8Array) =>
            ipcRenderer.invoke("aether:direct-share-verify", id, pieceSize, hashes),
        finish: (id: string) => ipcRenderer.invoke("aether:direct-share-finish", id),
        setState: (id: string, state: string) => ipcRenderer.invoke("aether:direct-share-set-state", id, state),
        list: () => ipcRenderer.invoke("aether:direct-share-list"),
        remove: (id: string) => ipcRenderer.invoke("aether:direct-share-remove", id),
        showInFolder: (id: string) => ipcRenderer.invoke("aether:direct-share-show", id),
        open: (id: string) => ipcRenderer.invoke("aether:direct-share-open", id),
        freeSpace: () => ipcRenderer.invoke("aether:direct-share-free-space"),
    } satisfies DirectShareApi,

    // Homeserver requests without a CORS preflight before each one; see homeserver-fetch.ts.
    homeserverFetch: {
        fetch: (request: HomeserverFetchRequest): Promise<HomeserverFetchResponse> =>
            ipcRenderer.invoke("aether:homeserver-fetch", request),
        abort: (id: string): void => ipcRenderer.send("aether:homeserver-fetch-abort", id),
    },

    // X.509 hardware-key IPC
    x509: {
        getUserCertificate: () => ipcRenderer.invoke("x509", "getUserCertificate"),
        listHardwareKeys: () => ipcRenderer.invoke("x509", "listHardwareKeys"),
        getKeyState: (serialNumber: string) => ipcRenderer.invoke("x509", "getKeyState", serialNumber),
        logIntoKey: (serialNumber: string, pin: string) => ipcRenderer.invoke("x509", "logIntoKey", serialNumber, pin),
        signData: (serialNumber: string, data: Uint8Array) =>
            ipcRenderer.invoke("x509", "signData", serialNumber, data),
    } satisfies X509Api,
});
