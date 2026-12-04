/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import type { Widget } from "matrix-widget-api";

import { getWidgetPermissionUrl, jitsiConferenceOrigin } from "./jitsiConferenceOrigin";

describe("Jitsi conference origin", () => {
    it("accepts the deployment's configured HTTPS host and port", () => {
        expect(jitsiConferenceOrigin("Meet.example.org:8443", "meet.example.org:8443")).toBe(
            "https://meet.example.org:8443",
        );
    });

    it.each([
        undefined,
        "other.example.org",
        "meet.example.org:8443",
        "https://meet.example.org",
        "meet.example.org/path",
    ])("rejects an invalid or unconfigured conference destination (%s)", (domain) =>
        expect(jitsiConferenceOrigin(domain, "meet.example.org")).toBeUndefined(),
    );

    it("identifies the destination of OpenID data instead of the wrapper page", () => {
        const widget = { jitsiOrigin: "https://meet.example.org", templateUrl: "https://app.example.org/jitsi.html" };
        expect(getWidgetPermissionUrl(widget as unknown as Widget)).toBe(widget.jitsiOrigin);
    });
});
