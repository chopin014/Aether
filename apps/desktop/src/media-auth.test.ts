/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BrowserWindow, ipcMain } from "electron";

import { RENDERER_ANSWER_TIMEOUT_MS, setupMediaAuth } from "./media-auth.js";

type Handler = (
    req: {
        url: string;
        requestHeaders: Record<string, string>;
        webContents: unknown;
        frame: unknown;
        initiatorOrigin: string;
        resourceType: string;
    },
    callback: (r: object) => void,
) => void;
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
    let contents: { mainFrame: { url: string }; send: ReturnType<typeof vi.fn> };
    let window: BrowserWindow;
    // Answers the page gives, by channel; a missing channel is a page that does not answer.
    let answers: Record<string, unknown>;

    beforeEach(() => {
        vi.useFakeTimers();
        answers = {};
        contents = {
            mainFrame: { url: "vector://vector/webapp/" },
            send: vi.fn((channel: string) => {
                if (channel in answers)
                    queueMicrotask(() =>
                        ipcMain.emit(channel, { sender: contents, senderFrame: contents.mainFrame }, answers[channel]),
                    );
            }),
        };
        window = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
        setupMediaAuth(window);
    });

    afterEach(() => {
        ipcMain.removeAllListeners();
        vi.useRealTimers();
    });

    const run = (handler: Handler, url: string, options: Partial<Parameters<Handler>[0]> = {}): Promise<object> =>
        new Promise((resolve) =>
            handler(
                {
                    url,
                    requestHeaders: {},
                    webContents: contents,
                    frame: contents.mainFrame,
                    initiatorOrigin: "vector://vector",
                    resourceType: "image",
                    ...options,
                },
                resolve,
            ),
        );

    it("keeps credentials and URL rewrites scoped to the app frame", async () => {
        const widget = { url: "https://widget.example.org/" };
        await expect(
            run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`, { frame: widget }),
        ).resolves.toEqual({});
        await expect(
            run(handlers.request!, `${HS}/_matrix/media/v3/download/a/b`, { resourceType: "subFrame" }),
        ).resolves.toEqual({});
        await expect(
            run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`, { initiatorOrigin: widget.url }),
        ).resolves.toEqual({});
        expect(contents.send).not.toHaveBeenCalled();
    });

    it("adds the access token to authenticated media on the homeserver", async () => {
        answers = { mediaCredentials: { homeserver: HS, token: "token" } };
        await expect(run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`)).resolves.toEqual({
            requestHeaders: { Authorization: "Bearer token" },
        });
    });

    it("asks the page once for media requests made at the same time", async () => {
        answers = { mediaCredentials: { homeserver: HS, token: "token" } };
        const results = await Promise.all(
            Array.from({ length: 20 }, (_, i) =>
                run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/${i}`),
            ),
        );
        expect(results.every((r) => JSON.stringify(r).includes("Bearer token"))).toBe(true);
        expect(contents.send.mock.calls.filter(([channel]) => channel === "mediaCredentials")).toHaveLength(1);
        expect(ipcMain.listenerCount("mediaCredentials")).toBe(0);
    });

    it("lets a media request go ahead unchanged when the page does not answer", async () => {
        const result = run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`);
        await vi.advanceTimersByTimeAsync(RENDERER_ANSWER_TIMEOUT_MS);
        await expect(result).resolves.toEqual({});
        expect(ipcMain.listenerCount("mediaCredentials")).toBe(0);
    });

    it("ignores an answer from anything but the main window", async () => {
        const result = run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`);
        ipcMain.emit("mediaCredentials", { sender: {} }, { homeserver: HS, token: "not trusted" });
        await vi.advanceTimersByTimeAsync(RENDERER_ANSWER_TIMEOUT_MS);
        await expect(result).resolves.toEqual({});
    });

    it("always answers Chromium, even when handling the request fails", async () => {
        answers = { mediaCredentials: { homeserver: "not a url", token: "token" } };
        await expect(run(handlers.headers!, `${HS}/_matrix/client/v1/media/download/a/b`)).resolves.toEqual({});
    });

    it("redirects legacy media to authenticated media when the server supports it", async () => {
        answers = {
            mediaCredentials: { homeserver: HS, token: "token" },
            serverSupportedVersions: { versions: ["v1.11"] },
        };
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
