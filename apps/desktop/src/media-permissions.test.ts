/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { Session, WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";

import { setupMediaPermissions } from "./media-permissions.js";

describe("desktop media permissions", () => {
    it("restricts permission checks and requests to supported permissions in the application frame", () => {
        const session = { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() };
        const appUrl = "vector://vector/webapp/";
        const owner = { getURL: () => appUrl } as WebContents;
        setupMediaPermissions(session as unknown as Session, owner);
        const check = session.setPermissionCheckHandler.mock.lastCall![0];
        const request = session.setPermissionRequestHandler.mock.lastCall![0];

        expect(check(owner, "media", "vector://vector", { isMainFrame: true })).toBe(true);
        expect(check(owner, "media", "vector://vector/", { isMainFrame: true })).toBe(true);
        expect(check(owner, "media", "vector://vector", { isMainFrame: false })).toBe(false);
        expect(check(owner, "clipboard-read", "https://other.example", { isMainFrame: true })).toBe(false);
        expect(check(owner, "serial", "vector://vector", { isMainFrame: true })).toBe(false);

        const callUrl = appUrl + "widgets/element-call/";
        expect(check(owner, "media", "vector://vector", { isMainFrame: false, requestingUrl: callUrl })).toBe(true);
        expect(check(owner, "display-capture", "vector://vector", { isMainFrame: false, requestingUrl: callUrl })).toBe(
            false,
        );

        const callback = vi.fn();
        request(owner, "display-capture", callback, { isMainFrame: true, requestingUrl: appUrl });
        request(owner, "media", callback, { isMainFrame: false, requestingUrl: appUrl });
        request(owner, "media", callback, { isMainFrame: true, requestingUrl: "vector://vector/webapp/jitsi.html" });
        request(null, "notifications", callback, { isMainFrame: true, requestingUrl: appUrl });
        expect(callback.mock.calls).toEqual([[true], [false], [false], [false]]);
    });
});
