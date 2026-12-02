/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { Tray, nativeImage, type BrowserWindow } from "electron";
import { writeFile } from "node:fs/promises";

import { getConfig } from "./config.js";

vi.mock("electron", () => ({
    Tray: vi.fn(
        class {
            public setToolTip = vi.fn();
            public setContextMenu = vi.fn();
            public on = vi.fn();
            public setImage = vi.fn();
            public destroy = vi.fn();
        },
    ),
    Menu: {
        buildFromTemplate: vi.fn(),
    },
    nativeImage: {
        createFromPath: vi.fn(),
        createFromDataURL: vi.fn(),
    },
    app: {
        isPackaged: true,
        getPath: vi.fn(() => "/tmp"),
    },
}));

vi.mock("node:fs/promises", () => ({ writeFile: vi.fn() }));
vi.mock("png-to-ico", () => ({ default: vi.fn(async (png: Buffer) => png) }));
vi.mock("./build-config.js", () => ({ getBuildConfig: () => ({}) }));
vi.mock("./icon.js");
vi.mock("./config.js");

describe("create", () => {
    let create: () => Promise<void>;
    let destroy: () => void;

    beforeEach(async () => {
        // The tray is disabled on macOS so test under win32
        vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        ({ create, destroy } = await import("./tray.js"));
    });

    afterEach(() => {
        destroy();
        global.mainWindow = null;
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    it("should use config.brand", async () => {
        vi.mocked(getConfig).mockReturnValue({ brand: "ChatApp", help_url: "HELP_URL", web_base_url: "WEB_BASE_URL" });
        await create();
        const tray = vi.mocked(Tray).mock.instances[0];
        expect(tray.setToolTip).toHaveBeenCalledWith("ChatApp");
    });

    it.each(["linux", "win32"] as const)(
        "keeps Aether branding when the renderer updates the %s tray",
        async (platform) => {
            vi.spyOn(process, "platform", "get").mockReturnValue(platform);
            vi.mocked(getConfig).mockReturnValue({ brand: "Aether", help_url: "", web_base_url: "" });
            const webContents = new EventEmitter();
            global.mainWindow = { webContents, setIcon: vi.fn() } as unknown as BrowserWindow;
            const packagedPng = readFileSync("aether/icon.png");
            const rendererPng = readFileSync("../web/res/vector-icons/512.png");
            const defaultIcon = { toPNG: () => packagedPng } as Electron.NativeImage;
            vi.mocked(nativeImage.createFromPath).mockReturnValue(defaultIcon);
            vi.mocked(nativeImage.createFromDataURL).mockImplementation((url) => {
                const png = Buffer.from(url.split(",")[1], "base64");
                return { toPNG: () => png } as Electron.NativeImage;
            });
            await create();
            const tray = vi.mocked(Tray).mock.instances[0];
            const faviconUpdated = webContents.listeners("page-favicon-updated")[0];

            // A zero-count badge redraw emits the original favicon as a data URL too.
            await faviconUpdated({}, [`data:image/png;base64,${rendererPng.toString("base64")}`]);
            const url = vi.mocked(nativeImage.createFromDataURL).mock.calls[0][0];
            expect(Buffer.from(url.split(",")[1], "base64").equals(packagedPng)).toBe(true);
            expect(tray.setImage).toHaveBeenCalled();

            await faviconUpdated({}, []);
            expect(tray.setImage).toHaveBeenLastCalledWith(defaultIcon);
        },
    );

    describe("Windows badge icons", () => {
        const badge = (n: number): string => `data:image/png;base64,${Buffer.from(`badge-${n}`).toString("base64")}`;

        async function setup(): Promise<{
            tray: InstanceType<typeof Tray>;
            faviconUpdated: (...args: unknown[]) => Promise<void>;
        }> {
            vi.mocked(getConfig).mockReturnValue({ brand: "Aether", help_url: "", web_base_url: "" });
            const webContents = new EventEmitter();
            global.mainWindow = { webContents, setIcon: vi.fn() } as unknown as BrowserWindow;
            vi.mocked(nativeImage.createFromPath).mockImplementation(
                (file) => ({ file, toPNG: () => Buffer.from("") }) as unknown as Electron.NativeImage,
            );
            vi.mocked(nativeImage.createFromDataURL).mockImplementation(
                (url) => ({ toPNG: () => Buffer.from(url) }) as unknown as Electron.NativeImage,
            );
            await create();
            const tray = vi.mocked(Tray).mock.instances[0];
            const faviconUpdated = webContents.listeners("page-favicon-updated")[0] as (
                ...args: unknown[]
            ) => Promise<void>;
            return { tray, faviconUpdated };
        }

        it("writes each badge's icon once, to a file of its own", async () => {
            const { tray, faviconUpdated } = await setup();
            await faviconUpdated({}, [badge(1)]);
            await faviconUpdated({}, [badge(2)]);
            await faviconUpdated({}, [badge(1)]);

            expect(writeFile).toHaveBeenCalledTimes(2);
            const files = vi.mocked(writeFile).mock.calls.map(([file]) => file);
            expect(new Set(files).size).toBe(2);
            expect(vi.mocked(tray.setImage).mock.calls.at(-1)![0]).toMatchObject({ file: files[0] });
        });

        it("never replaces a newer badge with an older one that took longer to convert", async () => {
            const { tray, faviconUpdated } = await setup();
            const slow = Promise.withResolvers<void>();
            vi.mocked(writeFile).mockImplementationOnce(() => slow.promise);
            const first = faviconUpdated({}, [badge(3)]);
            await faviconUpdated({}, [badge(4)]);
            slow.resolve();
            await first;

            expect(tray.setImage).toHaveBeenCalledTimes(1);
            const fourth = vi.mocked(writeFile).mock.calls[1][0];
            expect(vi.mocked(tray.setImage).mock.calls[0][0]).toMatchObject({ file: fourth });
        });
    });
});
