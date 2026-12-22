import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BrowserWindow, ipcMain } from "electron";

import { RENDERER_ANSWER_TIMEOUT_MS, setupMediaAuth } from "./media-auth.js";

type Handler = (req: { url: string; requestHeaders?: Record<string, string> }, callback: (r: object) => void) => void;
const handlers: { request?: Handler; headers?: Handler } = {};

vi.mock("electron", () => ({
    ipcMain: new EventEmitter(),
    session: {
        defaultSession: {
            webRequest: {
                onBeforeRequest: (handler: Handler): void => {
                    handlers.request = handler;
                },
                onBeforeSendHeaders: (handler: Handler): void => {
                    handlers.headers = handler;
                },
            },
        },
    },
}));

vi.mock("./embed-referrer.js", () => ({ withEmbedReferrer: (): undefined => undefined }));

const HS = "https://matrix.example.org";

describe("media auth", () => {
    let contents: { send: ReturnType<typeof vi.fn> };
    let window: BrowserWindow;
    // Answers the page gives, by channel; a missing channel is a page that does not answer.
    let answers: Record<string, unknown>;

    beforeEach(() => {
        vi.useFakeTimers();
        answers = {};
        contents = {
            send: vi.fn((channel: string) => {
                if (channel in answers)
                    queueMicrotask(() => ipcMain.emit(channel, { sender: contents }, answers[channel]));
            }),
        };
        window = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
        setupMediaAuth(window);
    });

    afterEach(() => {
        ipcMain.removeAllListeners();
        vi.useRealTimers();
    });

    const run = (handler: Handler, url: string): Promise<object> =>
        new Promise((resolve) => handler({ url, requestHeaders: {} }, resolve));

    it("adds the access token to authenticated media on the homeserver", async () => {
        answers = { homeserverUrl: HS, userAccessToken: "token" };
        await expect(run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`)).resolves.toEqual({
            requestHeaders: { Authorization: "Bearer token" },
        });
    });

    it("asks the page once for media requests made at the same time", async () => {
        answers = { homeserverUrl: HS, userAccessToken: "token" };
        const results = await Promise.all(
            Array.from({ length: 20 }, (_, i) =>
                run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/${i}`),
            ),
        );
        expect(results.every((r) => JSON.stringify(r).includes("Bearer token"))).toBe(true);
        expect(contents.send.mock.calls.filter(([channel]) => channel === "userAccessToken")).toHaveLength(1);
        expect(contents.send.mock.calls.filter(([channel]) => channel === "homeserverUrl")).toHaveLength(1);
        expect(ipcMain.listenerCount("userAccessToken")).toBe(0);
    });

    it("lets a media request go ahead unchanged when the page does not answer", async () => {
        const result = run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`);
        await vi.advanceTimersByTimeAsync(RENDERER_ANSWER_TIMEOUT_MS);
        await expect(result).resolves.toEqual({});
        expect(ipcMain.listenerCount("homeserverUrl")).toBe(0);
    });

    it("ignores an answer from anything but the main window", async () => {
        const result = run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`);
        ipcMain.emit("homeserverUrl", { sender: {} }, "https://attacker.example");
        await vi.advanceTimersByTimeAsync(RENDERER_ANSWER_TIMEOUT_MS);
        await expect(result).resolves.toEqual({});
    });

    it("always answers Chromium, even when handling the request fails", async () => {
        answers = { homeserverUrl: "not a url" };
        await expect(run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`)).resolves.toEqual({});
    });

    describe("once the page has told its session", () => {
        const media = `${HS}/_matrix/client/v1/media/download/a/b`;
        const tell = (told: unknown, sender: unknown = contents): boolean =>
            ipcMain.emit("mediaSession", { sender }, told);

        it("handles media without asking the page", async () => {
            tell({ homeserverUrl: HS, accessToken: "told" });
            await expect(run(handlers.request!, `${HS}/_matrix/media/v3/download/a/b`)).resolves.toEqual({
                redirectURL: media,
            });
            await expect(run(handlers.headers!, media)).resolves.toEqual({
                requestHeaders: { Authorization: "Bearer told" },
            });
            expect(contents.send).not.toHaveBeenCalled();
        });

        it("uses the token of the latest session", async () => {
            tell({ homeserverUrl: HS, accessToken: "old" });
            tell({ homeserverUrl: HS, accessToken: "new" });
            await expect(run(handlers.headers!, media)).resolves.toEqual({
                requestHeaders: { Authorization: "Bearer new" },
            });
        });

        it("sends the token nowhere but the homeserver", async () => {
            tell({ homeserverUrl: HS, accessToken: "told" });
            await expect(
                run(handlers.headers!, "https://other.example/_matrix/client/v1/media/download/a/b"),
            ).resolves.toEqual({});
        });

        it.each([undefined, {}, { homeserverUrl: HS }, { homeserverUrl: HS, accessToken: "" }])(
            "asks the page again once told %j",
            async (told) => {
                tell({ homeserverUrl: HS, accessToken: "old" });
                tell(told);
                answers = { homeserverUrl: HS, userAccessToken: "asked" };
                await expect(run(handlers.headers!, media)).resolves.toEqual({
                    requestHeaders: { Authorization: "Bearer asked" },
                });
            },
        );

        it("ignores a session told by anything but the main window", async () => {
            tell({ homeserverUrl: "https://other.example", accessToken: "bad" }, {});
            answers = { homeserverUrl: HS, userAccessToken: "asked" };
            await expect(run(handlers.headers!, media)).resolves.toEqual({
                requestHeaders: { Authorization: "Bearer asked" },
            });
        });
    });

    it("redirects legacy media to authenticated media when the server supports it", async () => {
        answers = { serverSupportedVersions: { versions: ["v1.11"] }, userAccessToken: "token" };
        await expect(run(handlers.request!, `${HS}/_matrix/media/v3/download/a/b`)).resolves.toEqual({
            redirectURL: `${HS}/_matrix/client/v1/media/download/a/b`,
        });
    });

    it("leaves legacy media alone when the page does not answer", async () => {
        const result = run(handlers.request!, `${HS}/_matrix/media/v3/download/a/b`);
        await vi.advanceTimersByTimeAsync(RENDERER_ANSWER_TIMEOUT_MS * 2);
        await expect(result).resolves.toEqual({});
    });
});
