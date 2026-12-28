/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { expect, describe, it, beforeEach, afterEach, vi } from "vitest";
import { app, desktopCapturer, nativeImage, powerMonitor, TouchBar } from "electron";

import { getConfig } from "./config.js";
import { consumeDisplayMediaCallback, setSelectedDisplayMediaSource } from "./displayMediaCallback.js";
import { clearData } from "./store.js";

const {
    ipcHandlers,
    mockStore,
    send,
    randomArray,
    getUpdaterState,
    getUpdaterFeedUrl,
    netFetch,
    fetchDiscordTemplate,
    fetchForLinkPreview,
} = vi.hoisted(() => ({
    ipcHandlers: {} as Record<string, (...args: unknown[]) => unknown>,
    mockStore: {
        isSecretUndecryptable: vi.fn<(key: string) => Promise<boolean>>(),
        setSecret: vi.fn<(key: string, secret: string) => Promise<void>>(),
        getSecret: vi.fn<(key: string) => Promise<string | undefined>>(),
        deleteSecret: vi.fn<(key: string) => Promise<void>>(),
        set: vi.fn<(key: string, value: unknown) => void>(),
        get: vi.fn<(key: string) => unknown>(),
    },
    send: vi.fn(),
    randomArray: vi.fn<(len: number) => Promise<string>>(),
    getUpdaterState: vi.fn(),
    getUpdaterFeedUrl: vi.fn(),
    netFetch: vi.fn(),
    fetchDiscordTemplate: vi.fn(),
    fetchForLinkPreview: vi.fn(),
}));

vi.mock("electron", () => ({
    app: {
        getVersion: vi.fn(() => "1.0.0"),
        getLocale: vi.fn(() => "pt-BR"),
        getPreferredSystemLanguages: vi.fn(() => ["pt-BR", "en-US"]),
    },
    desktopCapturer: { getSources: vi.fn() },
    ipcMain: {
        on: vi.fn((channel: string, cb: (...a: unknown[]) => unknown) => {
            ipcHandlers[channel] = cb;
        }),
        once: vi.fn((channel: string, cb: (...a: unknown[]) => unknown) => {
            ipcHandlers[channel] = cb;
        }),
        handle: vi.fn((channel: string, cb: (...a: unknown[]) => unknown) => {
            ipcHandlers[channel] = cb;
        }),
    },
    powerMonitor: { getSystemIdleTime: vi.fn(() => 42) },
    powerSaveBlocker: { isStarted: vi.fn(), start: vi.fn(), stop: vi.fn() },
    TouchBar: class {
        static TouchBarPopover = class {};
        static TouchBarButton = vi.fn(function () {});
    },
    nativeImage: { createFromBuffer: vi.fn() },
    net: { fetch: netFetch },
}));

vi.mock("./store.js", () => ({
    default: { instance: mockStore },
    clearData: vi.fn(),
    SafeStorageDecryptionError: class SafeStorageDecryptionError extends Error {
        public override name = "SafeStorageDecryptionError";
    },
}));
vi.mock("./utils.js", () => ({ randomArray }));
vi.mock("./displayMediaCallback.js", () => ({
    consumeDisplayMediaCallback: vi.fn(),
    setSelectedDisplayMediaSource: vi.fn(),
}));
vi.mock("./config.js");
vi.mock("./updater.js", () => ({
    desktopUpdater: { getState: getUpdaterState, getFeedUrl: getUpdaterFeedUrl },
}));
const isDoNotDisturbActive = vi.fn<() => Promise<boolean | undefined>>();
vi.mock("./system-do-not-disturb.js", () => ({ systemDoNotDisturb: { isActive: isDoNotDisturbActive } }));

vi.mock("./discord-template.js", () => ({ fetchDiscordTemplate }));
vi.mock("./link-preview-fetch.js", () => ({ fetchForLinkPreview }));
vi.mock("./link-preview-proxy.js", () => ({ linkPreviewRequest: vi.fn(() => "request") }));

await import("./ipc.js");

const ARGS = ["@alice:example.org", "DEVICEID"];

async function callIpc(name: string, id = 1, args: unknown[] = ARGS): Promise<void> {
    const sender = global.mainWindow?.webContents;
    await ipcHandlers["ipcCall"]({ sender, senderFrame: sender?.mainFrame }, { id, name, args });
}

describe("ipc pickle key handling", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        randomArray.mockResolvedValue("GENERATEDKEY");
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send } };
    });

    describe("createPickleKey", () => {
        it("refuses to overwrite an existing but undecryptable pickle key", async () => {
            mockStore.isSecretUndecryptable.mockResolvedValue(true);

            await callIpc("createPickleKey", 7);

            expect(mockStore.setSecret).not.toHaveBeenCalled();
            expect(send).toHaveBeenCalledWith("ipcReply", { id: 7, reply: null });
        });

        it("creates and stores a new pickle key when none is present", async () => {
            mockStore.isSecretUndecryptable.mockResolvedValue(false);

            await callIpc("createPickleKey", 8);

            expect(mockStore.setSecret).toHaveBeenCalledWith("@alice:example.org|DEVICEID", "GENERATEDKEY");
            expect(send).toHaveBeenCalledWith("ipcReply", { id: 8, reply: "GENERATEDKEY" });
        });
    });

    describe("getPickleKey", () => {
        beforeEach(() => {
            vi.spyOn(console, "error").mockImplementation(() => {});
        });

        afterEach(() => {
            vi.mocked(console.error).mockRestore();
        });

        it("returns the stored pickle key", async () => {
            mockStore.getSecret.mockResolvedValue("STOREDKEY");

            await callIpc("getPickleKey", 9);

            expect(send).toHaveBeenCalledWith("ipcReply", { id: 9, reply: "STOREDKEY" });
        });

        it("returns null when no pickle key is stored", async () => {
            mockStore.getSecret.mockResolvedValue(undefined);

            await callIpc("getPickleKey", 10);

            expect(send).toHaveBeenCalledWith("ipcReply", { id: 10, reply: null });
        });

        it("replies with an error, rather than null, when getSecret throws", async () => {
            mockStore.getSecret.mockRejectedValue(new Error("safeStorage unavailable"));

            await callIpc("getPickleKey", 11);

            expect(send).toHaveBeenCalledWith("ipcReply", {
                id: 11,
                error: { name: "Error", message: "safeStorage unavailable" },
            });
        });

        it("replies with an error when the secret is present but cannot be decrypted", async () => {
            const { SafeStorageDecryptionError } = await import("./store.js");
            mockStore.getSecret.mockRejectedValue(
                new SafeStorageDecryptionError("Failed to decrypt safeStorage secret"),
            );

            await callIpc("getPickleKey", 12);

            expect(send).toHaveBeenCalledWith("ipcReply", {
                id: 12,
                error: {
                    name: "SafeStorageDecryptionError",
                    message: "Failed to decrypt safeStorage secret",
                },
            });
        });
    });
});

describe("getConfig", () => {
    it("should call config.getConfig and return the value", async () => {
        const config = { brand: "BRAND", help_url: "HELP_URL", web_base_url: "WEB_BASE_URL" };
        vi.mocked(getConfig).mockReturnValue(config);

        const handler = ipcHandlers["getConfig"];
        expect(handler).toBeDefined();

        expect(handler({})).toStrictEqual(config);
        expect(getConfig).toHaveBeenCalled();
    });
});

describe("ipcCall: getDesktopCapturerSources", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(desktopCapturer.getSources).mockReset();
        vi.spyOn(console, "error").mockImplementation(() => {});
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send } };
    });

    afterEach(() => {
        vi.mocked(console.error).mockRestore();
    });

    it("maps the native sources to id/name/thumbnailURL", async () => {
        vi.mocked(desktopCapturer.getSources).mockResolvedValue([
            { id: "screen:1", name: "Screen 1", thumbnail: { toDataURL: (): string => "data:thumb" } },
        ] as never);

        await callIpc("getDesktopCapturerSources", 11, [{ types: ["screen"] }]);

        expect(send).toHaveBeenCalledWith("ipcReply", {
            id: 11,
            reply: [{ id: "screen:1", name: "Screen 1", thumbnailURL: "data:thumb" }],
        });
    });

    it("replies with an empty list rather than leaving the picker awaiting when getSources rejects", async () => {
        vi.mocked(desktopCapturer.getSources).mockRejectedValue(new Error("native failure"));

        await callIpc("getDesktopCapturerSources", 12, [{}]);

        expect(send).toHaveBeenCalledWith("ipcReply", { id: 12, reply: [] });
    });
});

describe("ipcCall: clearStorage", () => {
    const session = { flushStorageData: vi.fn(), clearStorageData: vi.fn() };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(clearData).mockReset();
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send, session } };
    });

    it("clears data for the window's session without relaunching", async () => {
        await callIpc("clearStorage", 15, []);

        expect(clearData).toHaveBeenCalledExactlyOnceWith(session);
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 15, reply: null });
    });

    it("answers with an error when clearing fails, so the page does not wait forever", async () => {
        vi.mocked(clearData).mockRejectedValue(new Error("busy"));

        await callIpc("clearStorage", 16, []);

        expect(send).toHaveBeenCalledWith("ipcReply", { id: 16, error: { name: "Error", message: "busy" } });
    });
});

describe("desktop update state IPC", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        const mainFrame = {};
        (global as unknown as { mainWindow: unknown }).mainWindow = {
            webContents: { mainFrame, send },
        };
    });

    it("returns the current state only to the main frame", async () => {
        const mainWindow = (global as unknown as { mainWindow: { webContents: { mainFrame: unknown } } }).mainWindow;
        const state = { status: "ready", currentVersion: "0.1.0", version: "0.2.0" };
        getUpdaterState.mockReturnValue(state);

        await ipcHandlers.ipcCall(
            { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame },
            { id: 42, name: "getDesktopUpdateState", args: [] },
        );

        expect(getUpdaterState).toHaveBeenCalledExactlyOnceWith();
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 42, reply: state });

        await ipcHandlers.ipcCall(
            { sender: mainWindow.webContents, senderFrame: {} },
            { id: 43, name: "getDesktopUpdateState", args: [] },
        );
        expect(send).not.toHaveBeenCalledWith("ipcReply", expect.objectContaining({ id: 43 }));
    });

    it("returns the public release page only for a supported installation", async () => {
        const mainWindow = (global as unknown as { mainWindow: { webContents: { mainFrame: unknown } } }).mainWindow;
        const event = { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame };
        getUpdaterFeedUrl.mockReturnValue("https://github.com/chopin014/Aether/releases");

        await ipcHandlers.ipcCall(event, { id: 44, name: "getUpdateFeedUrl", args: [] });
        expect(send).toHaveBeenCalledWith("ipcReply", {
            id: 44,
            reply: "https://github.com/chopin014/Aether/releases",
        });

        vi.clearAllMocks();
        getUpdaterFeedUrl.mockReturnValue(undefined);
        (global as unknown as { mainWindow: unknown }).mainWindow = {
            webContents: { mainFrame: event.senderFrame, send },
        };
        const supportedWindow = (global as unknown as { mainWindow: { webContents: unknown } }).mainWindow;
        await ipcHandlers.ipcCall(
            { sender: supportedWindow.webContents, senderFrame: event.senderFrame },
            { id: 45, name: "getUpdateFeedUrl", args: [] },
        );
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 45, reply: undefined });
    });
});

describe("ipcCall: breadcrumbs", () => {
    const session = { fetch: vi.fn<typeof fetch>() };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
        vi.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 404 }));
        (global as unknown as { mainWindow: unknown }).mainWindow = {
            webContents: { send, session },
            setTouchBar: vi.fn(),
        };
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("loads avatars through the window session so authenticated media interception applies", async () => {
        const avatarUrl = "https://example.org/_matrix/media/v3/thumbnail/example.org/avatar";
        const bytes = new Uint8Array([1, 2, 3]);
        session.fetch.mockResolvedValue(new Response(bytes));
        const icon = {} as Electron.NativeImage;
        vi.mocked(nativeImage.createFromBuffer).mockReturnValue(icon);

        await callIpc("breadcrumbs", 16, [
            [
                { roomId: "!room:example.org", avatarUrl, initial: "R" },
                { roomId: "!no-avatar:example.org", avatarUrl: null, initial: "N" },
            ],
        ]);

        expect(session.fetch).toHaveBeenCalledExactlyOnceWith(avatarUrl);
        expect(global.fetch).not.toHaveBeenCalled();
        await vi.waitFor(() => {
            expect(nativeImage.createFromBuffer).toHaveBeenCalledExactlyOnceWith(Buffer.from(bytes));
            expect(vi.mocked(TouchBar.TouchBarButton).mock.instances[0]).toMatchObject({ icon, label: "" });
        });
    });
});

describe("ipcCall: callDisplayMediaCallback", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(consumeDisplayMediaCallback).mockReset();
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { send } };
    });

    it("invokes the consumed callback once with the chosen video source", async () => {
        const callback = vi.fn();
        vi.mocked(consumeDisplayMediaCallback).mockReturnValue(callback);

        await callIpc("callDisplayMediaCallback", 13, [{ id: "screen:1" }]);

        expect(consumeDisplayMediaCallback).toHaveBeenCalledTimes(1);
        expect(callback).toHaveBeenCalledWith({ video: { id: "screen:1" } });
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 13, reply: null });
    });

    it("records the native display id from the source list used by the picker", async () => {
        vi.mocked(desktopCapturer.getSources).mockResolvedValue([
            { id: "screen:3:0", display_id: "232", name: "Display", thumbnail: { toDataURL: () => "" } },
        ] as Electron.DesktopCapturerSource[]);
        await callIpc("getDesktopCapturerSources", 17, [{ types: ["screen"] }]);
        vi.mocked(consumeDisplayMediaCallback).mockReturnValue(vi.fn());
        await callIpc("callDisplayMediaCallback", 18, [{ id: "screen:3:0", display_id: "spoofed" }]);

        expect(setSelectedDisplayMediaSource).toHaveBeenCalledExactlyOnceWith({ id: "screen:3:0", display_id: "232" });
    });

    it("denies capture when the source picker is cancelled", async () => {
        const callback = vi.fn();
        vi.mocked(consumeDisplayMediaCallback).mockReturnValue(callback);

        await callIpc("callDisplayMediaCallback", 15, [null]);

        expect(callback).toHaveBeenCalledExactlyOnceWith(null);
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 15, reply: null });
    });

    it("is a safe no-op when a stale or duplicate IPC finds no pending callback", async () => {
        vi.mocked(consumeDisplayMediaCallback).mockReturnValue(null);

        await callIpc("callDisplayMediaCallback", 14, [{}]);

        expect(send).toHaveBeenCalledWith("ipcReply", { id: 14, reply: null });
    });
});

describe("native window theme IPC", () => {
    it("accepts colours only from the main window's top-level renderer", async () => {
        const setTitleBarOverlay = vi.fn();
        const mainFrame = {};
        const webContents = { mainFrame, send };
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents, setTitleBarOverlay };
        vi.mocked(getConfig).mockReturnValue({
            brand: "Aether",
            help_url: "https://example.org/help",
            web_base_url: "vector://vector/webapp/",
            features: { feature_desktop_shell: true },
        });
        const payload = { id: 1, name: "setWindowControlsTheme", args: ["#ffffff", "#4c5070"] };
        await ipcHandlers.ipcCall({ sender: {}, senderFrame: mainFrame }, payload);
        await ipcHandlers.ipcCall({ sender: webContents, senderFrame: {} }, payload);
        expect(setTitleBarOverlay).not.toHaveBeenCalled();
        await ipcHandlers.ipcCall({ sender: webContents, senderFrame: mainFrame }, payload);
        if (process.platform === "linux" || process.platform === "win32") {
            expect(setTitleBarOverlay).toHaveBeenCalledWith({ color: "#ffffff", symbolColor: "#4c5070" });
        } else {
            expect(setTitleBarOverlay).not.toHaveBeenCalled();
        }
    });
});

describe("system language IPC", () => {
    it("should return operating system preferences to the renderer", async () => {
        global.mainWindow = { webContents: { send } } as unknown as Electron.BrowserWindow;
        await callIpc("getSystemLanguages");
        expect(app.getPreferredSystemLanguages).toHaveBeenCalled();
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 1, reply: ["pt-BR", "en-US"] });
    });
});

describe("system Do Not Disturb IPC", () => {
    it.each([
        [true, true],
        [false, false],
        [undefined, null],
    ])("answers %s from the system as %s", async (state, reply) => {
        global.mainWindow = { webContents: { send } } as unknown as Electron.BrowserWindow;
        isDoNotDisturbActive.mockResolvedValue(state);
        send.mockClear();
        await callIpc("getSystemDoNotDisturb");
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 1, reply });
    });
});

describe("system idle time IPC", () => {
    it("should return the seconds since the last input anywhere on the computer", async () => {
        global.mainWindow = { webContents: { send } } as unknown as Electron.BrowserWindow;
        await callIpc("getSystemIdleTime");
        expect(powerMonitor.getSystemIdleTime).toHaveBeenCalled();
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 1, reply: 42 });
    });
});

describe("ipcCall: fetchForLinkPreview", () => {
    const LINK = "https://example.org/";

    beforeEach(() => {
        vi.clearAllMocks();
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { mainFrame: {}, send } };
    });

    it("reads a site for the app's own page, in the person's language", async () => {
        fetchForLinkPreview.mockResolvedValue({ status: 200 });
        await callIpc("fetchForLinkPreview", 71, [LINK, "page"]);
        expect(fetchForLinkPreview).toHaveBeenCalledWith(LINK, "page", "pt-BR", "request");
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 71, reply: { status: 200 } });
    });

    it("answers a failure with an error", async () => {
        fetchForLinkPreview.mockRejectedValue(new Error("Not on the internet"));
        await callIpc("fetchForLinkPreview", 72, ["http://127.0.0.1/", "page"]);
        const error = { name: "LinkPreviewError", message: "Not on the internet" };
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 72, error });
    });

    it("does nothing for other windows and for frames in the page", async () => {
        const sender = global.mainWindow!.webContents;
        const payload = { id: 73, name: "fetchForLinkPreview", args: [LINK, "page"] };
        await ipcHandlers["ipcCall"]({ sender, senderFrame: {} }, payload);
        const other = { mainFrame: {} };
        await ipcHandlers["ipcCall"]({ sender: other, senderFrame: other.mainFrame }, payload);
        expect(fetchForLinkPreview).not.toHaveBeenCalled();
    });
});

describe("ipcCall: fetchDiscordTemplate", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        (global as unknown as { mainWindow: unknown }).mainWindow = { webContents: { mainFrame: {}, send } };
    });

    it("fetches the template with Electron's network stack for the app's own page", async () => {
        fetchDiscordTemplate.mockResolvedValue({ status: 200, body: { code: "abc" } });

        await callIpc("fetchDiscordTemplate", 61, ["abc"]);

        expect(fetchDiscordTemplate).toHaveBeenCalledWith("abc", expect.any(Function));
        const init = { method: "GET" };
        fetchDiscordTemplate.mock.calls[0][1]("https://discord.com/x", init);
        expect(netFetch).toHaveBeenCalledWith("https://discord.com/x", init);
        expect(send).toHaveBeenCalledWith("ipcReply", { id: 61, reply: { status: 200, body: { code: "abc" } } });
    });

    it("answers a failure with an error", async () => {
        fetchDiscordTemplate.mockRejectedValue(new Error("Not a Discord template code"));

        await callIpc("fetchDiscordTemplate", 62, ["../x"]);

        expect(send).toHaveBeenCalledWith("ipcReply", {
            id: 62,
            error: { name: "DiscordTemplateError", message: "Not a Discord template code" },
        });
    });

    it("ignores frames inside the app", async () => {
        const sender = (global as unknown as { mainWindow: { webContents: unknown } }).mainWindow.webContents;
        await ipcHandlers["ipcCall"](
            { sender, senderFrame: {} },
            { id: 63, name: "fetchDiscordTemplate", args: ["abc"] },
        );

        expect(fetchDiscordTemplate).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });
});
