/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type ArrivalIntent } from "@element-hq/web-shared-components";

/**
 * What the arrival remembers while the person is in their browser. Signing in through the browser reloads the
 * app, so this lives in session storage, beside the sign-in state that {@link startOAuthLogin} keeps there.
 */
export interface ArrivalSession {
    /** When the sky's clock started, so it carries on through the reload. */
    clockOrigin: number;
    intent: ArrivalIntent;
}

const KEY = "aether_arrival";

/** Notes that the arrival sent the person to their browser. */
export function saveArrivalSession(session: ArrivalSession): void {
    try {
        window.sessionStorage.setItem(KEY, JSON.stringify(session));
    } catch {
        // Without session storage the app still signs in; it just skips the arrival on the way back.
    }
}

/** The arrival the person left for their browser from, if any. */
export function loadArrivalSession(): ArrivalSession | null {
    try {
        const value = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null");
        if (typeof value?.clockOrigin !== "number") return null;
        return { clockOrigin: value.clockOrigin, intent: value.intent === "signin" ? "signin" : "create" };
    } catch {
        return null;
    }
}

export function clearArrivalSession(): void {
    try {
        window.sessionStorage.removeItem(KEY);
    } catch {
        // Nothing to clear.
    }
}
