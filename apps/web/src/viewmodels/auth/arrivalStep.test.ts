/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it } from "vitest";

import { arrivalStepFor, type AppSignInState } from "./arrivalStep";
import Views from "../../Views";

const state = (changes: Partial<AppSignInState>): AppSignInState => ({
    view: Views.LOADING,
    ready: false,
    hasPage: false,
    pendingInitialSync: false,
    ...changes,
});

describe("arrivalStepFor", () => {
    it.each([
        [state({}), { kind: "progress", progress: "signing_in" }],
        [state({ pendingInitialSync: true }), { kind: "progress", progress: "syncing" }],
        [state({ view: Views.PENDING_CLIENT_START }), { kind: "progress", progress: "syncing" }],
        [state({ view: Views.E2E_SETUP }), { kind: "progress", progress: "securing" }],
        [state({ view: Views.E2E_SETUP, cryptoSetupFailed: true }), { kind: "dismiss" }],
        [state({ view: Views.LOGGED_IN }), { kind: "progress", progress: "syncing" }],
        [state({ view: Views.LOGGED_IN, ready: true }), { kind: "progress", progress: "syncing" }],
        [state({ view: Views.LOGGED_IN, ready: true, hasPage: true }), { kind: "arrive" }],
        [state({ view: Views.COMPLETE_SECURITY }), { kind: "unlock" }],
        [state({ view: Views.WELCOME }), { kind: "fail" }],
        [state({ view: Views.LOGIN }), { kind: "fail" }],
        [state({ view: Views.SOFT_LOGOUT }), { kind: "fail" }],
        [state({ view: Views.LOCK_STOLEN }), { kind: "dismiss" }],
        [state({ view: Views.CONFIRM_LOCK_THEFT }), { kind: "dismiss" }],
    ])("maps %o to %o", (input, step) => {
        expect(arrivalStepFor(input)).toEqual(step);
    });
});
