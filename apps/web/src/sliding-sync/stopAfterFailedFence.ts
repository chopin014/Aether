import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import Modal from "../Modal";
import ErrorDialog from "../components/views/dialogs/ErrorDialog";
import { _t } from "../languageHandler";
import SdkConfig from "../SdkConfig";
import { SlidingSyncManager } from "../SlidingSyncManager";

/**
 * Stop syncing once a session's saved sliding sync position could not be fenced, and tell the user. The position is
 * still trusted by its nonce, so nothing may sync, reload or carry on past it. The next start tries to fence it again
 * before any request, and stops there if it still cannot.
 * @param client - The session's client, if it is still running.
 * @param error - Why fencing failed.
 */
export async function stopAfterFailedFence(client: MatrixClient | null | undefined, error: unknown): Promise<void> {
    logger.error("Could not fence the saved sliding sync position; syncing stops", error);
    const stopping = SlidingSyncManager.instance.shutdown();
    client?.stopClient();
    Modal.createDialog(ErrorDialog, {
        title: _t("error_sliding_sync_fence_title"),
        description: _t("error_sliding_sync_fence_description", { brand: SdkConfig.get().brand }),
    });
    await stopping;
}
