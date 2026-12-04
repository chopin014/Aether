/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { BrowserWindow, WebContents, WebFrameMain } from "electron";

/** The origin registered for the bundled renderer. */
export const APP_ORIGIN = "vector://vector";

/** Electron reports the origin as either a serialized origin or an origin URL. */
export function isAppOrigin(origin: string | undefined): boolean {
    return origin === APP_ORIGIN || origin === `${APP_ORIGIN}/`;
}

/** Only the bundled application document can use desktop privileges. */
export function isAppUrl(value: string): boolean {
    const url = URL.parse(value);
    return (
        url?.protocol === "vector:" &&
        url.host === "vector" &&
        !url.username &&
        !url.password &&
        (url.pathname === "/webapp/" || url.pathname === "/webapp/index.html")
    );
}

/** Checks both the owning WebContents and the exact main frame. */
export function isAppFrame(
    contents: WebContents | null | undefined,
    frame: WebFrameMain | null | undefined,
    owner = (global as typeof global & { mainWindow?: BrowserWindow | null }).mainWindow?.webContents,
): boolean {
    return !!contents && contents === owner && !!frame && frame === contents.mainFrame && isAppUrl(frame.url);
}

/** Checks the sender of an inbound privileged IPC message. */
export function isAppSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, owner?: WebContents): boolean {
    return isAppFrame(event.sender, event.senderFrame, owner);
}

/** Rejects a privileged IPC invocation from outside the app document. */
export function assertAppSender(event: Electron.IpcMainInvokeEvent, owner?: WebContents): void {
    if (!isAppSender(event, owner)) throw new Error("Invalid desktop IPC sender");
}

/** Builds a token key while keeping it outside other secret-store namespaces. */
export function accountSecretKey(userId: unknown, deviceId: unknown): string {
    if (
        typeof userId !== "string" ||
        !/^@[^|\s:]+:[^|\s]+$/.test(userId) ||
        typeof deviceId !== "string" ||
        !deviceId
    ) {
        throw new Error("Invalid account secret key");
    }
    return `${userId}|${deviceId}`;
}
