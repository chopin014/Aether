/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import type { DesktopActivitiesApi } from "shared-types";

import { type ElementCall } from "../../models/Call";

/**
 * Share a running game's window in a call. Where windows can be listed, the game's window answers the share request
 * without a picker; elsewhere the call's own picker opens. Throws when the share could not start.
 */
export async function streamGame(
    desktop: Pick<DesktopActivitiesApi, "prepareStream" | "cancelStream">,
    call: Pick<ElementCall, "screenShare" | "toggleScreenShare">,
    pid: number,
): Promise<void> {
    try {
        await desktop.prepareStream(pid).catch(() => null);
        if (!call.screenShare.sharing) await call.toggleScreenShare();
    } finally {
        // A share that did not start must not leave the game's window waiting for the next request.
        if (!call.screenShare.sharing) await desktop.cancelStream().catch(() => {});
    }
}
