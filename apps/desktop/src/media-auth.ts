/*
Copyright 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type BrowserWindow, type IpcMainEvent, ipcMain, session } from "electron";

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
                if (window.isDestroyed() || event.sender !== window.webContents) return;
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

/** The authenticated address of a legacy media URL. */
function authenticatedMediaUrl(url: URL): string {
    return url.href.replace(/\/media\/v3\/(.*)\//, "/client/v1/media/$1/");
}

/** What media requests need from the page while someone is signed in to a homeserver with authenticated media. */
interface MediaSession {
    homeserverUrl: string;
    accessToken: string;
}

function readMediaSession(told: unknown): MediaSession | undefined {
    const { homeserverUrl, accessToken } = (told ?? {}) as Partial<Record<keyof MediaSession, unknown>>;
    if (typeof homeserverUrl !== "string" || typeof accessToken !== "string" || !accessToken) return undefined;
    return { homeserverUrl, accessToken };
}

export function setupMediaAuth(window: BrowserWindow): void {
    // The page tells its session when it starts, each time its token changes, and when it ends. While it is known no
    // question is asked, since the page can take long to answer while it draws. As for answers, only the main window
    // decides where the access token is sent.
    let mediaSession: MediaSession | undefined;
    ipcMain.on("mediaSession", (event: IpcMainEvent, told: unknown) => {
        if (window.isDestroyed() || event.sender !== window.webContents) return;
        mediaSession = readMediaSession(told);
    });

    // Check for feature support from the server.
    const getSupportedVersions = createRendererQuestion<string[]>(
        window,
        "serverSupportedVersions",
        (answer) => (answer as { versions?: string[] } | undefined)?.versions || [],
        [],
    );
    const getAccessToken = createRendererQuestion<string | undefined>(
        window,
        "userAccessToken",
        (answer) => (typeof answer === "string" ? answer : undefined),
        undefined,
    );
    const getHomeserverUrl = createRendererQuestion<string | undefined>(
        window,
        "homeserverUrl",
        (answer) => (typeof answer === "string" ? answer : undefined),
        undefined,
    );

    session.defaultSession.webRequest.onBeforeRequest(async (req, callback) => {
        // This handler emulates the element-web service worker, where URLs are rewritten late in the request
        // for backwards compatibility. As authenticated media becomes more prevalent, this should be replaced
        // by the app using authenticated URLs from the outset.
        try {
            const url = new URL(req.url);
            if (
                !url.pathname.startsWith("/_matrix/media/v3/download") &&
                !url.pathname.startsWith("/_matrix/media/v3/thumbnail")
            ) {
                return callback({}); // not a URL we care about
            }

            if (mediaSession) return callback({ redirectURL: authenticatedMediaUrl(url) });

            const supportedVersions = await getSupportedVersions();
            // We have to check that the access token is truthy otherwise we'd be intercepting pre-login media request too,
            // e.g. those required for SSO button icons.
            const accessToken = await getAccessToken();
            if (supportedVersions.includes("v1.11") && accessToken) {
                return callback({ redirectURL: authenticatedMediaUrl(url) });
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
        try {
            const url = new URL(req.url);
            if (!url.pathname.startsWith("/_matrix/client/v1/media")) {
                return callback({}); // invoke unmodified
            }

            // Is this request actually going to the homeserver?
            // We don't combine this check with the one above on purpose.
            // We're fetching the homeserver url through IPC and should do so
            // as sparingly as possible.
            const current = mediaSession;
            const homeserver = current?.homeserverUrl ?? (await getHomeserverUrl());
            const isRequestToHomeServer = homeserver && url.origin === new URL(homeserver).origin;
            if (!isRequestToHomeServer) {
                return callback({}); // invoke unmodified
            }

            // Only add authorization header to authenticated media URLs. This emulates the service worker
            // behaviour in element-web.
            const accessToken = current?.accessToken ?? (await getAccessToken());
            // `accessToken` can be falsy, but if we're trying to download media without authentication
            // then we should expect failure anyway.
            const headers = { ...req.requestHeaders, Authorization: `Bearer ${accessToken}` };
            return callback({ requestHeaders: headers });
        } catch (e) {
            console.error(e);
            // A request the handler never answers is held by Chromium for good.
            return callback({});
        }
    });
}
