/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type BrowserWindow, type IpcMainEvent, ipcMain, session } from "electron";

import { isAppOrigin, isAppFrame, isAppSender } from "./app-frame.js";
import { withEmbedReferrer } from "./embed-referrer.js";

/** How long a media request waits for the page to answer before it goes ahead without what it asked for. */
export const RENDERER_ANSWER_TIMEOUT_MS = 10_000;

/**
 * Ask the page for something over IPC, such as the access token. Media requests made at the same time share one
 * question, a request goes ahead without an answer when the page does not answer in time (it may be busy, reloading or
 * gone), and only the main window's answer counts, since the answer decides where the access token is sent.
 */
function createRendererQuestion<T>(
    window: BrowserWindow,
    channel: string,
    read: (answer: unknown) => T,
    unanswered: T,
): () => Promise<T> {
    let pending: Promise<T> | undefined;
    return () => {
        pending ??= new Promise<T>((resolve) => {
            const finish = (value: T): void => {
                clearTimeout(timer);
                ipcMain.removeListener(channel, onAnswer);
                pending = undefined;
                resolve(value);
            };
            const onAnswer = (event: IpcMainEvent, answer: unknown): void => {
                if (window.isDestroyed() || !isAppSender(event, window.webContents)) return;
                finish(read(answer));
            };
            const timer = setTimeout(() => finish(unanswered), RENDERER_ANSWER_TIMEOUT_MS);
            ipcMain.on(channel, onAnswer);
            if (window.isDestroyed()) finish(unanswered);
            else window.webContents.send(channel); // ask now that the listener exists
        });
        return pending;
    };
}

export function setupMediaAuth(window: BrowserWindow): void {
    const fromApp = (
        request: Electron.OnBeforeRequestListenerDetails | Electron.OnBeforeSendHeadersListenerDetails,
    ): boolean =>
        !window.isDestroyed() &&
        isAppOrigin(request.initiatorOrigin) &&
        request.resourceType !== "mainFrame" &&
        request.resourceType !== "subFrame" &&
        isAppFrame(request.webContents, request.frame, window.webContents);

    // Check for feature support from the server.
    const getSupportedVersions = createRendererQuestion<string[]>(
        window,
        "serverSupportedVersions",
        (answer) => (answer as { versions?: string[] } | undefined)?.versions || [],
        [],
    );
    // Read the URL and token from the same client, even if the user switches accounts during the request.
    const getCredentials = createRendererQuestion<{ homeserver: string; token: string } | undefined>(
        window,
        "mediaCredentials",
        (answer) => {
            const credentials = answer as { homeserver?: unknown; token?: unknown } | undefined;
            if (
                typeof credentials?.homeserver === "string" &&
                typeof credentials.token === "string" &&
                credentials.token
            ) {
                return { homeserver: credentials.homeserver, token: credentials.token };
            }
        },
        undefined,
    );

    session.defaultSession.webRequest.onBeforeRequest(async (req, callback) => {
        // This handler emulates the element-web service worker, where URLs are rewritten late in the request
        // for backwards compatibility. As authenticated media becomes more prevalent, this should be replaced
        // by the app using authenticated URLs from the outset.
        if (!fromApp(req)) return callback({});
        try {
            const url = new URL(req.url);
            if (
                !url.pathname.startsWith("/_matrix/media/v3/download/") &&
                !url.pathname.startsWith("/_matrix/media/v3/thumbnail/")
            ) {
                return callback({}); // not a URL we care about
            }

            const credentials = await getCredentials();
            if (!credentials || url.origin !== new URL(credentials.homeserver).origin) return callback({});
            // Leave unauthenticated media alone, such as the icons on the SSO screen.
            const supportedVersions = await getSupportedVersions();
            if (supportedVersions.includes("v1.11") && fromApp(req)) {
                url.href = url.href.replace(/\/media\/v3\/(.*)\//, "/client/v1/media/$1/");
                return callback({ redirectURL: url.toString() });
            } else {
                return callback({}); // no support == no modification
            }
        } catch (e) {
            console.error(e);
            // A request the handler never answers is held by Chromium for good.
            return callback({});
        }
    });

    // Electron keeps one listener per event, so headers for other requests are added here too.
    session.defaultSession.webRequest.onBeforeSendHeaders(async (req, callback) => {
        const embedHeaders = withEmbedReferrer(req.url, req.requestHeaders);
        if (embedHeaders) return callback({ requestHeaders: embedHeaders });
        if (!fromApp(req)) return callback({});
        try {
            const url = new URL(req.url);
            if (!/^\/_matrix\/client\/v1\/media\/(download|thumbnail)\//.test(url.pathname)) {
                return callback({}); // invoke unmodified
            }

            const credentials = await getCredentials();
            if (!credentials || url.origin !== new URL(credentials.homeserver).origin || !fromApp(req)) {
                return callback({});
            }
            const headers = { ...req.requestHeaders, Authorization: `Bearer ${credentials.token}` };
            return callback({ requestHeaders: headers });
        } catch (e) {
            console.error(e);
            // A request the handler never answers is held by Chromium for good.
            return callback({});
        }
    });
}
