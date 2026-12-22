import SettingController from "./SettingController";
import PlatformPeg from "../../PlatformPeg";
import { _t } from "../../languageHandler";
import { SlidingSyncManager } from "../../SlidingSyncManager";
import { ResumeSession } from "../../sliding-sync/ResumeSession";
import { stopAfterFailedFence } from "../../sliding-sync/stopAfterFailedFence";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { type SettingLevel } from "../SettingLevel";

/**
 * Controls `feature_sliding_sync_resume`, which applies from the next start. Turning it off fences what was saved to
 * resume first, so no later start continues from it; when that fails, syncing stops instead of reloading.
 */
export class SlidingSyncResumeController extends SettingController {
    public async onChange(_level: SettingLevel, _roomId: string | null, newValue: unknown): Promise<void> {
        const client = MatrixClientPeg.get();
        const userId = client?.getUserId();
        const deviceId = client?.getDeviceId();
        if (!newValue && userId && deviceId) {
            try {
                await ResumeSession.instance.invalidate(userId, deviceId, SlidingSyncManager.instance.liveCache);
            } catch (error) {
                // The saved position is still trusted: syncing stops and nothing reloads past it.
                await stopAfterFailedFence(client, error);
                return;
            }
        }
        PlatformPeg.get()?.reload();
    }

    public get settingDisabled(): boolean | string {
        // It can always be turned off. Turning it on needs sliding sync.
        if (
            !this.settingsStore.getValue("feature_sliding_sync_resume") &&
            !this.settingsStore.getValue("feature_simplified_sliding_sync")
        ) {
            return _t("labs|sliding_sync_resume_needs_sliding_sync");
        }
        return false;
    }
}
