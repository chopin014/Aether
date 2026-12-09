import type { DesktopActivitiesApi } from "shared-types";

import { type ElementCall } from "../../models/Call";

/**
 * Share a running game's window in a call. Where windows can be listed, the game's window answers the share request
 * without a picker; elsewhere the call's own picker opens. Throws when the share could not start.
 *
 * @param stillWanted - Checked once the window is prepared; when it says no, nothing is shared.
 */
export async function streamGame(
    desktop: Pick<DesktopActivitiesApi, "prepareStream" | "cancelStream">,
    call: Pick<ElementCall, "screenShare" | "toggleScreenShare">,
    pid: number,
    stillWanted: () => boolean = () => true,
): Promise<void> {
    try {
        await desktop.prepareStream(pid).catch(() => null);
        if (!call.screenShare.sharing && stillWanted()) await call.toggleScreenShare();
    } finally {
        // A share that did not start must not leave the game's window waiting for the next request.
        if (!call.screenShare.sharing) await desktop.cancelStream().catch(() => {});
    }
}
