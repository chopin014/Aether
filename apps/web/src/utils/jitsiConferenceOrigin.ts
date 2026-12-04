/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { Widget } from "matrix-widget-api";

/** Returns the HTTPS origin only when the conference uses the deployment's configured host. */
export function jitsiConferenceOrigin(domain: unknown, configuredDomain: string): string | undefined {
    const parse = (host: unknown): URL | undefined => {
        if (typeof host !== "string" || !/^[a-z0-9.:[\]-]+$/i.test(host)) return;
        const url = `https://${host}`;
        if (URL.canParse(url)) return new URL(url);
    };
    const conference = parse(domain);
    return conference && conference.origin === parse(configuredDomain)?.origin ? conference.origin : undefined;
}

/** The destination shown to the user and used to remember disclosure of OpenID tokens. */
export function getWidgetPermissionUrl(widget: Widget): string {
    if ("jitsiOrigin" in widget && typeof widget.jitsiOrigin === "string") return widget.jitsiOrigin;
    return widget.templateUrl;
}
