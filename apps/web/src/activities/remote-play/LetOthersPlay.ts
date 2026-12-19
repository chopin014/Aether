import { logger } from "matrix-js-sdk/src/logger";

import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";

/**
 * The most people a call may have for a screen share to let others play by default. Every player gets their own
 * direct stream from the sharer's computer, which a small call carries well; in a bigger one the person turns it on.
 */
const LET_OTHERS_PLAY_AUTOMATIC_MAX_PEOPLE = 8;

/**
 * Whether a screen share from this device lets people in the call ask to play and use the computer: the person's own
 * choice, or, until they make one, whether the call is small enough.
 * @param people - how many people are in the call.
 */
export function letsOthersPlay(people: number): boolean {
    const choice = SettingsStore.getValue("desktopLetOthersPlay");
    if (typeof choice === "boolean") return choice;
    return people <= LET_OTHERS_PLAY_AUTOMATIC_MAX_PEOPLE;
}

/** Remembers the person's choice on this device, for every share from now on. */
export function setLetsOthersPlay(on: boolean): void {
    void SettingsStore.setValue("desktopLetOthersPlay", null, SettingLevel.DEVICE, on).catch((error) =>
        logger.warn("Could not save whether shares let others play", error),
    );
}
