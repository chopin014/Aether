import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { screen, type BrowserWindow } from "electron";

import type Store from "./store.js";
import { DESKTOP_SHELL_CONTROLS_HEIGHT_PX } from "./desktop-shell-titlebar.js";
import { drawWindowButtons, windowButtonTargets, type WindowButtonColors } from "./window-buttons.js";

/** The secret that the picture is encrypted with. */
const KEY_NAME = "last-screen-key";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The least time between two pictures taken because the person went to another window. */
export const KEEP_INTERVAL_MS = 30_000;

/**
 * What the page shows: the chats, the chats under something passing such as a dialog or a menu, or neither, such as a
 * sign-in screen.
 */
type PageView = "chats" | "covered" | "other";

/** Runs in the page. A constant, so nothing from outside reaches it. */
const PAGE_VIEW_SCRIPT = `(() => {
    if (!document.querySelector(".mx_MatrixChat")) return "other";
    // Some closed popovers stay in the page without taking any space.
    const over = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], .mx_Dialog')];
    return over.some((element) => element.getClientRects().length > 0) ? "covered" : "chats";
})()`;

/** Runs in the page, like the one above. */
const TARGETS_SCRIPT = "window.electron?.pictureTargets?.() ?? []";

/**
 * A picture as it is kept: a header of 32-bit little-endian numbers (this magic number, width, height, flags, and the
 * window's place), and then its BGRA pixels in runs. A run is a count, whose top bit says whether one pixel follows
 * that many times or that many different pixels do. A window is mostly flat colours, so this is small, and both this
 * and native/aether-picture.h, which draws it before the app is up, are done with it in a few milliseconds.
 */
const PICTURE_MAGIC = 0x31534c41;
const HEADER_NUMBERS = 6;
const FLAG_MAXIMIZED = 1;
/** The place in the header is where the window really was. */
const FLAG_PLACED = 2;
/** After the pixels follow the picture's targets as JSON, and then its length in bytes. */
const FLAG_TARGETS = 4;
const REPEATED = 0x80000000;

/** Where a picture's window was. `x` and `y` are left out if the system does not tell. */
export interface PicturePlace {
    maximized: boolean;
    x?: number;
    y?: number;
}

/**
 * Something in a picture that can be clicked: its left, top, width and height in pixels of the screen from the corner of
 * the page, and what it is. The preload script makes them and finds the same thing in the page again.
 */
export type PictureTarget = [left: number, top: number, width: number, height: number, what: string];

/** A click on a picture: the place in pixels of the screen from the corner of the page, and the time. */
export interface PictureClick {
    x: number;
    y: number;
    at: number;
}

/** What the page gets of the last screen. */
export interface LastScreenForPage {
    /** Nothing while the launcher shows it. */
    picture?: Uint8Array;
    targets: PictureTarget[];
    /** The clicks on it so far. */
    clicks: PictureClick[];
}

/** The targets of a picture that {@link encodePicture} made. */
export function pictureTargets(picture: Buffer): PictureTarget[] {
    if (!(picture.readUInt32LE(12) & FLAG_TARGETS)) return [];
    const end = picture.byteLength - 4;
    return JSON.parse(picture.toString("utf8", end - picture.readUInt32LE(end), end));
}

/**
 * Turn pixels into the form they are kept in.
 * @param pixels - BGRA pixels, `width * height` of them.
 * @param targets - What can be clicked in it.
 */
export function encodePicture(
    pixels: Uint8Array,
    width: number,
    height: number,
    place: PicturePlace,
    targets: PictureTarget[] = [],
): Buffer {
    const count = width * height;
    if (pixels.byteLength !== count * 4) throw new Error("The picture does not have the size it says");
    const input =
        pixels.byteOffset % 4 === 0
            ? new Uint32Array(pixels.buffer, pixels.byteOffset, count)
            : new Uint32Array(pixels.slice().buffer);
    // Runs of one pixel only start at three of them, so the runs are never longer than the pixels, give or take one.
    const output = new Uint32Array(HEADER_NUMBERS + count + 2);
    const placed = place.x !== undefined && place.y !== undefined;
    output[0] = PICTURE_MAGIC;
    output[1] = width;
    output[2] = height;
    output[3] =
        (place.maximized ? FLAG_MAXIMIZED : 0) | (placed ? FLAG_PLACED : 0) | (targets.length > 0 ? FLAG_TARGETS : 0);
    output[4] = placed ? place.x! : 0;
    output[5] = placed ? place.y! : 0;

    let end = HEADER_NUMBERS;
    let different = 0;
    const writeDifferent = (before: number): void => {
        if (before === different) return;
        output[end++] = before - different;
        output.set(input.subarray(different, before), end);
        end += before - different;
    };
    for (let i = 0; i < count;) {
        const pixel = input[i];
        let next = i + 1;
        while (next < count && input[next] === pixel) next++;
        if (next - i >= 3) {
            writeDifferent(i);
            output[end++] = REPEATED | (next - i);
            output[end++] = pixel;
            different = next;
        }
        i = next;
    }
    writeDifferent(count);
    const picture = Buffer.from(output.buffer, 0, end * 4);
    if (targets.length === 0) return picture;
    const json = Buffer.from(JSON.stringify(targets));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(json.byteLength);
    return Buffer.concat([picture, json, length]);
}

type SecretStore = Pick<Store, "get" | "getSecret" | "setSecret" | "deleteSecret">;

/**
 * Keeps a picture of the chats as they were last seen, so that the next launch can show it while the app
 * is still starting: the launcher at once (see launcher.ts), and the preload script over the page.
 *
 * The picture shows messages, so it is encrypted with a key held in the same place as the access token, and forgotten
 * on sign-out. None is kept while the window is protected from screenshots.
 */
export class LastScreen {
    private static internalInstance?: LastScreen;

    /** The one in use, if startup got that far. */
    public static get instance(): LastScreen | undefined {
        return LastScreen.internalInstance;
    }

    /** Goes up when the picture is forgotten, so that one still being written is dropped. */
    private generation = 0;
    private lastKept = 0;
    private writing: Promise<void> = Promise.resolve();

    /**
     * @param file - Where the picture is kept.
     * @param store - The desktop store, for the key and for whether screenshots are allowed.
     * @param shareKey - Gives the launcher the key, or takes it back.
     * @param buttonColors - The colours of the buttons that the system draws over the page, if it does.
     */
    public constructor(
        private readonly file: string,
        private readonly store: SecretStore,
        private readonly shareKey: (key: Buffer | undefined) => void = () => {},
        private readonly buttonColors: () => WindowButtonColors | undefined = () => undefined,
    ) {
        LastScreen.internalInstance = this;
    }

    /** Keep what the window shows, unless one was kept a moment ago. */
    public async keepOccasionally(window: BrowserWindow): Promise<void> {
        if (Date.now() - this.lastKept < KEEP_INTERVAL_MS) return;
        await this.keep(window);
    }

    /**
     * Keep what the window shows. Does nothing if the window is hidden or something covers the chats, which leaves the
     * earlier picture.
     *
     * @param window - The main window.
     * @param onTaken - Called when the window may change, before the picture is written.
     */
    public async keep(window: BrowserWindow, onTaken?: () => void): Promise<void> {
        const generation = this.generation;
        let picture: Buffer | undefined;
        try {
            picture = await this.take(window);
        } catch (e) {
            console.warn("Could not take a picture of the last screen", e);
        } finally {
            onTaken?.();
        }
        if (!picture || generation !== this.generation) return;
        const taken = picture;
        this.lastKept = Date.now();
        this.writing = this.writing
            .then(() => this.write(taken, generation))
            .catch((e) => {
                console.warn("Could not keep the last screen", e);
            });
        await this.writing;
    }

    /** The picture kept last, as {@link encodePicture} made it, or nothing if there is none that can be read. */
    public async read(): Promise<Buffer | undefined> {
        if (this.store.get("enableContentProtection")) {
            await this.forget().catch((e) => console.warn("Could not forget the last screen", e));
            return undefined;
        }
        try {
            const [data, key] = await Promise.all([readFile(this.file), this.store.getSecret(KEY_NAME)]);
            if (!key) return undefined;
            const keyBytes = Buffer.from(key, "base64");
            // The launcher's copy does not outlive the computer being restarted.
            this.shareKey(keyBytes);
            const decipher = createDecipheriv("aes-256-gcm", keyBytes, data.subarray(0, IV_BYTES));
            decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
            return Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Could not read the last screen", e);
            return undefined;
        }
    }

    /** Remove the picture and its key, such as when the person signs out. */
    public async forget(): Promise<void> {
        this.generation++;
        this.lastKept = 0;
        await this.writing;
        await rm(this.file, { force: true });
        this.shareKey(undefined);
        await this.store.deleteSecret(KEY_NAME);
    }

    private async take(window: BrowserWindow): Promise<Buffer | undefined> {
        if (window.isDestroyed() || !window.isVisible() || window.isMinimized()) return undefined;
        const { webContents } = window;
        if (webContents.isDestroyed() || webContents.isCrashed()) return undefined;
        if (this.store.get("enableContentProtection")) {
            await this.forget();
            return undefined;
        }
        const view: PageView = await webContents.executeJavaScript(PAGE_VIEW_SCRIPT);
        if (view === "other") await this.forget();
        if (view !== "chats") return undefined;
        const targets: PictureTarget[] = await webContents.executeJavaScript(TARGETS_SCRIPT);

        const image = await webContents.capturePage();
        if (image.isEmpty()) return undefined;
        const scaleFactor = Math.max(...image.getScaleFactors());
        const pixels = image.toBitmap({ scaleFactor });
        const width = Math.round(image.getSize().width * scaleFactor);
        const height = pixels.byteLength / 4 / width;
        const place: PicturePlace = { maximized: window.isMaximized() || window.isFullScreen() };
        if (process.platform === "linux" && process.env.XDG_SESSION_TYPE === "x11") {
            const bounds = window.getContentBounds();
            place.x = Math.round(bounds.x * scaleFactor);
            place.y = Math.round(bounds.y * scaleFactor);
        }
        if (process.platform === "win32") {
            const { x, y } = screen.dipToScreenRect(window, window.getContentBounds());
            place.x = x;
            place.y = y;
            const colors = window.isFullScreen() ? undefined : this.buttonColors();
            if (colors) {
                const height = DESKTOP_SHELL_CONTROLS_HEIGHT_PX;
                drawWindowButtons(pixels, width, scaleFactor, height, window.isMaximized(), colors);
                targets.push(...windowButtonTargets(width, scaleFactor, height));
            }
        }
        return encodePicture(pixels, width, height, place, targets);
    }

    private async write(picture: Buffer, generation: number): Promise<void> {
        const key = await this.key();
        const iv = randomBytes(IV_BYTES);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        const content = [cipher.update(picture), cipher.final()];
        if (generation !== this.generation) return;
        // Written beside it and then renamed, so that a launch never finds half a picture.
        const partial = `${this.file}.new`;
        await writeFile(partial, Buffer.concat([iv, cipher.getAuthTag(), ...content]), { mode: 0o600 });
        if (generation === this.generation) await rename(partial, this.file);
        else await rm(partial, { force: true });
    }

    /** The key that is in use, or a new one if there is none that can be read. */
    private async key(): Promise<Buffer> {
        const stored = await this.store.getSecret(KEY_NAME).catch(() => undefined);
        if (stored) return Buffer.from(stored, "base64");
        const key = randomBytes(KEY_BYTES);
        await this.store.setSecret(KEY_NAME, key.toString("base64"));
        this.shareKey(key);
        return key;
    }
}
