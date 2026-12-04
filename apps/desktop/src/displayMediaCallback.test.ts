/*
Copyright 2026 hayaksi1

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";
import type { WebFrameMain } from "electron";

import { consumeDisplayMediaCallback, setDisplayMediaCallback } from "./displayMediaCallback.js";

const owner = {} as WebFrameMain;
const widget = {} as WebFrameMain;

describe("display media requests", () => {
    afterEach(() => setDisplayMediaCallback(null));

    it("matches the requesting frame and picker before consuming the callback once", () => {
        const callback = vi.fn();
        const id = setDisplayMediaCallback(callback, owner);
        expect(consumeDisplayMediaCallback(widget, id)).toBeUndefined();
        expect(consumeDisplayMediaCallback(owner, "old picker")).toBeUndefined();
        expect(consumeDisplayMediaCallback(owner, id)).toBe(callback);
        expect(consumeDisplayMediaCallback(owner, id)).toBeUndefined();
    });

    it("denies superseded and cancelled requests", () => {
        const original = vi.fn();
        const current = vi.fn();
        const oldId = setDisplayMediaCallback(original, owner);
        const id = setDisplayMediaCallback(current, owner);
        expect(original).toHaveBeenCalledExactlyOnceWith(null);
        expect(consumeDisplayMediaCallback(owner, oldId)).toBeUndefined();
        setDisplayMediaCallback(null);
        expect(current).toHaveBeenCalledExactlyOnceWith(null);
        expect(consumeDisplayMediaCallback(owner, id)).toBeUndefined();
    });
});
