import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";

import { drawWindowButtons, isWindowButton } from "./window-buttons.js";
import { encodePicture, KEEP_INTERVAL_MS, LastScreen, pictureTargets } from "./last-screen.js";

vi.mock("electron", () => ({ screen: { dipToScreenRect: () => ({ x: 7, y: 8 }) } }));
vi.mock("./window-buttons.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./window-buttons.js")>()),
    drawWindowButtons: vi.fn(),
}));

/** The numbers of a picture, without its header. */
const runs = (picture: Buffer): number[] => [...new Uint32Array(new Uint8Array(picture).buffer)].slice(6);
const pixels = (...values: number[]): Uint8Array => new Uint8Array(new Uint32Array(values).buffer);

describe("encodePicture", () => {
    it("writes pixels that repeat once and others as they are", () => {
        const picture = encodePicture(pixels(1, 2, 2, 7, 7, 7, 7, 3), 4, 2, { maximized: true });
        expect([...new Uint32Array(new Uint8Array(picture).buffer)].slice(0, 6)).toEqual([0x31534c41, 4, 2, 1, 0, 0]);
        expect(runs(picture)).toEqual([3, 1, 2, 2, 0x80000004, 7, 1, 3]);
    });

    it("says where the window was if that is known", () => {
        const picture = encodePicture(pixels(1), 1, 1, { maximized: false, x: -5, y: 9 });
        expect(picture.readUInt32LE(12)).toBe(2);
        expect([picture.readInt32LE(16), picture.readInt32LE(20)]).toEqual([-5, 9]);
    });

    it("takes pixels that do not start at a whole number", () => {
        const shifted = new Uint8Array(9);
        shifted.set(pixels(5, 6), 1);
        expect(runs(encodePicture(shifted.subarray(1), 2, 1, { maximized: true }))).toEqual([2, 5, 6]);
    });

    it("goes without targets when there are none", () => {
        expect(pictureTargets(encodePicture(pixels(1), 1, 1, { maximized: true }))).toEqual([]);
    });

    it("refuses pixels of another size", () => {
        expect(() => encodePicture(pixels(1, 2), 1, 1, { maximized: true })).toThrow("size");
    });
});

describe("LastScreen", () => {
    let folder: string;
    let secrets: Map<string, string>;
    let contentProtection: boolean;
    let pageView: string;
    let shareKey: ReturnType<typeof vi.fn<(key: Buffer | undefined) => void>>;
    const file = (): string => path.join(folder, "last-screen");

    const store = {
        get: ((name: string) => (name === "enableContentProtection" ? contentProtection : undefined)) as never,
        getSecret: async (name: string) => secrets.get(name)!,
        setSecret: async (name: string, value: string) => void secrets.set(name, value),
        deleteSecret: async (name: string) => void secrets.delete(name),
    };
    const make = (): LastScreen => new LastScreen(file(), store, shareKey);

    const window = {
        isDestroyed: vi.fn(() => false),
        isVisible: vi.fn(() => true),
        isMinimized: vi.fn(() => false),
        isMaximized: vi.fn(() => true),
        isFullScreen: vi.fn(() => false),
        getContentBounds: vi.fn(() => ({ x: 1, y: 2, width: 2, height: 1 })),
        webContents: {
            isDestroyed: () => false,
            isCrashed: vi.fn(() => false),
            executeJavaScript: vi.fn(async (script: string) =>
                script.includes("pictureTargets") ? [[1, 2, 3, 4, "opens !ç:server"]] : pageView,
            ),
            capturePage: vi.fn(async () => ({
                isEmpty: () => false,
                getScaleFactors: () => [1, 2],
                getSize: () => ({ width: 1, height: 1 }),
                toBitmap: () => Buffer.from(pixels(1, 2, 3, 4)),
            })),
        },
    };
    const browserWindow = window as unknown as BrowserWindow;

    beforeEach(async () => {
        folder = await mkdtemp(path.join(tmpdir(), "last-screen-"));
        secrets = new Map();
        contentProtection = false;
        pageView = "chats";
        shareKey = vi.fn();
        vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        await rm(folder, { recursive: true, force: true });
    });

    it("keeps the screen for the next launch, encrypted", async () => {
        const onTaken = vi.fn();
        await make().keep(browserWindow, onTaken);
        expect(onTaken).toHaveBeenCalledTimes(1);
        expect((await stat(file())).mode & 0o777).toBe(0o600);
        const kept = await readFile(file());
        expect(kept.includes(Buffer.from("ALS1"))).toBe(false);
        expect(shareKey).toHaveBeenLastCalledWith(Buffer.from([...secrets.values()][0], "base64"));

        const picture = await make().read();
        expect([picture!.readUInt32LE(4), picture!.readUInt32LE(8)]).toEqual([2, 2]);
        expect(picture!.subarray(24, 44)).toEqual(Buffer.from(pixels(4, 1, 2, 3, 4)));
        expect(pictureTargets(picture!)).toEqual([[1, 2, 3, 4, "opens !ç:server"]]);
    });

    it("has nothing to show when there is no picture, no key or a damaged picture", async () => {
        await expect(make().read()).resolves.toBeUndefined();
        await make().keep(browserWindow);
        const kept = await readFile(file());
        kept[kept.length - 1] ^= 1;
        await writeFile(file(), kept);
        await expect(make().read()).resolves.toBeUndefined();
        await make().keep(browserWindow);
        secrets.clear();
        await expect(make().read()).resolves.toBeUndefined();
    });

    it("leaves the earlier picture while a dialog or menu covers the chats, or the window is hidden", async () => {
        await make().keep(browserWindow);
        const kept = await readFile(file());
        pageView = "covered";
        await make().keep(browserWindow);
        pageView = "chats";
        window.isVisible.mockReturnValueOnce(false);
        await make().keep(browserWindow);
        await expect(readFile(file())).resolves.toEqual(kept);
    });

    it("forgets the picture when the chats are gone, such as on the sign-in screen", async () => {
        await make().keep(browserWindow);
        pageView = "other";
        await make().keep(browserWindow);
        await expect(readFile(file())).rejects.toThrow("ENOENT");
        expect(secrets.size).toBe(0);
        expect(shareKey).toHaveBeenLastCalledWith(undefined);
    });

    it("neither keeps nor shows a picture while screenshots are not allowed", async () => {
        const lastScreen = make();
        await lastScreen.keep(browserWindow);
        contentProtection = true;
        await expect(lastScreen.read()).resolves.toBeUndefined();
        await expect(readFile(file())).rejects.toThrow("ENOENT");
        await lastScreen.keep(browserWindow);
        await expect(readFile(file())).rejects.toThrow("ENOENT");
    });

    it("does not write a picture taken before it was told to forget", async () => {
        const lastScreen = make();
        const keeping = lastScreen.keep(browserWindow);
        await lastScreen.forget();
        await keeping;
        await expect(readFile(file())).rejects.toThrow("ENOENT");
    });

    it("lets the window go on when taking the picture fails", async () => {
        window.webContents.capturePage.mockRejectedValueOnce(new Error("no surface"));
        const onTaken = vi.fn();
        await make().keep(browserWindow, onTaken);
        expect(onTaken).toHaveBeenCalledTimes(1);
        await expect(readFile(file())).rejects.toThrow("ENOENT");
    });

    it("draws the window's buttons into the picture on Windows, where the page has none", async () => {
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        const colors = { color: "#000000", symbolColor: "#ffffff" };
        const lastScreen = new LastScreen(file(), store, shareKey, () => colors);
        window.isFullScreen.mockReturnValueOnce(true).mockReturnValueOnce(true);
        window.isMaximized.mockReturnValueOnce(false);
        await lastScreen.keep(browserWindow);
        expect(drawWindowButtons).not.toHaveBeenCalled();

        window.isFullScreen.mockReturnValue(false);
        await lastScreen.keep(browserWindow);
        expect(drawWindowButtons).toHaveBeenCalledExactlyOnceWith(expect.anything(), 2, 2, 48, true, colors);
        const picture = (await lastScreen.read())!;
        expect(pictureTargets(picture).filter(isWindowButton)).toHaveLength(3);
        expect([picture.readInt32LE(16), picture.readInt32LE(20)]).toEqual([7, 8]);
    });

    it("keeps one only now and then while the person goes between windows", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const lastScreen = make();
        window.webContents.capturePage.mockClear();
        await lastScreen.keepOccasionally(browserWindow);
        await lastScreen.keepOccasionally(browserWindow);
        expect(window.webContents.capturePage).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + KEEP_INTERVAL_MS);
        await lastScreen.keepOccasionally(browserWindow);
        expect(window.webContents.capturePage).toHaveBeenCalledTimes(2);
    });
});
