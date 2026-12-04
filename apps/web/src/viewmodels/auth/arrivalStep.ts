/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type ArrivalProgress } from "@element-hq/web-shared-components";

import Views from "../../Views";

/** The parts of the app's state that say how far signing in has got. */
export interface AppSignInState {
    view: Views;
    /** The logged-in view has what it needs to show. */
    ready: boolean;
    /** The logged-in view knows which page to show. */
    hasPage: boolean;
    /** Signed in, waiting for the first sync. */
    pendingInitialSync: boolean;
    /** Setting up encryption for a new account failed, and the app needs to show it. */
    cryptoSetupFailed?: boolean;
}

/**
 * What the arrival should do, while the person is coming back from the browser, for a given app state.
 * - `progress`: still signing in; say which part.
 * - `unlock`: signed in on a new device; the person confirms it's them to unlock their messages.
 * - `arrive`: the app is ready to show.
 * - `fail`: signing in ended without a session; the app is back at the sign-in screens.
 * - `dismiss`: the app needs to show something of its own (another window holds the session, an old store, an
 *   error setting up encryption); the arrival steps aside.
 */
export type ArrivalStep =
    | { kind: "progress"; progress: ArrivalProgress }
    | { kind: "unlock" }
    | { kind: "arrive" }
    | { kind: "fail" }
    | { kind: "dismiss" };

export function arrivalStepFor(state: AppSignInState): ArrivalStep {
    switch (state.view) {
        case Views.LOADING:
            return { kind: "progress", progress: state.pendingInitialSync ? "syncing" : "signing_in" };
        case Views.PENDING_CLIENT_START:
            return { kind: "progress", progress: "syncing" };
        case Views.E2E_SETUP:
            return state.cryptoSetupFailed ? { kind: "dismiss" } : { kind: "progress", progress: "securing" };
        case Views.LOGGED_IN:
            return state.ready && state.hasPage ? { kind: "arrive" } : { kind: "progress", progress: "syncing" };
        case Views.COMPLETE_SECURITY:
            return { kind: "unlock" };
        case Views.WELCOME:
        case Views.LOGIN:
        case Views.REGISTER:
        case Views.SOFT_LOGOUT:
        case Views.FORGOT_PASSWORD:
            return { kind: "fail" };
        default:
            return { kind: "dismiss" };
    }
}
