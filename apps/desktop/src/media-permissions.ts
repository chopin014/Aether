/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { Session, WebContents } from "electron";

import { isAppOrigin, isAppUrl } from "./app-frame.js";

const permissions = new Set([
    "media",
    "display-capture",
    "clipboard-read",
    "clipboard-sanitized-write",
    "notifications",
    "fullscreen",
    "speaker-selection",
    "persistent-storage",
]);

function isBundledCallUrl(value: string | undefined): boolean {
    if (!value) return false;
    const url = URL.parse(value);
    return (
        url?.protocol === "vector:" &&
        url.host === "vector" &&
        !url.username &&
        !url.password &&
        (url.pathname === "/webapp/widgets/element-call/" || url.pathname === "/webapp/widgets/element-call/index.html")
    );
}

/** Installs the permission policy before the app or any widget can request access. */
export function setupMediaPermissions(session: Session, owner: WebContents): void {
    const allowed = (
        contents: WebContents | null,
        permission: string,
        { isMainFrame, requestingUrl }: { isMainFrame: boolean; requestingUrl?: string },
    ): boolean => {
        if (contents !== owner) return false;
        if (isMainFrame) return isAppUrl(requestingUrl ?? contents.getURL()) && permissions.has(permission);
        // The legacy iframe call runs the bundled Element Call client. Only generated call widgets
        // delegate media to this frame, and webContents checks still exclude other windows.
        return (
            isAppUrl(contents.getURL()) &&
            isBundledCallUrl(requestingUrl) &&
            (permission === "media" || permission === "speaker-selection")
        );
    };

    session.setPermissionCheckHandler(
        (contents, permission, origin, details) => isAppOrigin(origin) && allowed(contents, permission, details),
    );
    session.setPermissionRequestHandler((contents, permission, callback, details) => {
        callback(allowed(contents, permission, details));
    });
}
