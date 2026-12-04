/*
Copyright 2023, 2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { randomUUID } from "node:crypto";
import type { Streams, WebFrameMain } from "electron";

type DisplayMediaCallback = (streams: Streams | null) => void;

let pending: { callback: DisplayMediaCallback; frame: WebFrameMain; id: string; timeout: NodeJS.Timeout } | undefined;

/** Replaces the previous request, denying it if its picker was still open. */
export function setDisplayMediaCallback(callback: null): void;
export function setDisplayMediaCallback(callback: DisplayMediaCallback, frame: WebFrameMain): string;
export function setDisplayMediaCallback(callback: DisplayMediaCallback | null, frame?: WebFrameMain): string | void {
    if (pending) {
        const previous = pending;
        pending = undefined;
        clearTimeout(previous.timeout);
        previous.callback(null);
    }
    if (!callback || !frame) return;
    const id = randomUUID();
    const timeout = setTimeout(() => setDisplayMediaCallback(null), 120_000);
    pending = { callback, frame, id, timeout };
    return id;
}

/** Whether the requesting frame still has an active picker. */
export function hasDisplayMediaCallback(frame: WebFrameMain | null, id: unknown): boolean {
    return !!pending && pending.frame === frame && pending.id === id;
}

/** Consumes the request only for the frame and picker that opened it. */
export function consumeDisplayMediaCallback(frame: WebFrameMain | null, id: unknown): DisplayMediaCallback | undefined {
    if (!pending || frame !== pending.frame || id !== pending.id) return;
    const { callback, timeout } = pending;
    pending = undefined;
    clearTimeout(timeout);
    return callback;
}
