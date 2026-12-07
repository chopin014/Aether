/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearArrivalSession, loadArrivalSession, saveArrivalSession } from "./arrivalSession";

describe("arrivalSession", () => {
    beforeEach(() => {
        window.sessionStorage.clear();
        vi.restoreAllMocks();
    });

    it("keeps the arrival through a reload and forgets it when cleared", () => {
        expect(loadArrivalSession()).toBeNull();
        saveArrivalSession({ clockOrigin: 42, intent: "signin" });
        expect(loadArrivalSession()).toEqual({ clockOrigin: 42, intent: "signin" });
        clearArrivalSession();
        expect(loadArrivalSession()).toBeNull();
    });

    it("ignores what it cannot read", () => {
        window.sessionStorage.setItem("aether_arrival", "{not json");
        expect(loadArrivalSession()).toBeNull();
        window.sessionStorage.setItem("aether_arrival", JSON.stringify({ intent: "create" }));
        expect(loadArrivalSession()).toBeNull();
        window.sessionStorage.setItem("aether_arrival", JSON.stringify({ clockOrigin: 1, intent: "other" }));
        expect(loadArrivalSession()).toEqual({ clockOrigin: 1, intent: "create" });
    });

    it("carries on without session storage", () => {
        // As in a private window where the page may not use storage at all.
        vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
            throw new Error("denied");
        });
        expect(() => saveArrivalSession({ clockOrigin: 1, intent: "create" })).not.toThrow();
        expect(loadArrivalSession()).toBeNull();
        expect(() => clearArrivalSession()).not.toThrow();
    });
});
