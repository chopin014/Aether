import SettingsStore from "../settings/SettingsStore";

let enabled: boolean | undefined;

/**
 * Whether opening a room is split into shorter tasks, the `feature_sliced_room_switch` lab. Read once and kept: the lab
 * takes effect on reload, and the parts that read it, such as every message tile, should not look a setting up each
 * time.
 */
export function isSlicedRoomSwitch(): boolean {
    enabled ??= SettingsStore.getValue("feature_sliced_room_switch");
    return enabled;
}

/**
 * Whether a room's message composer is drawn a task after its messages: with the lab on, for the plain composer only.
 * The keys typed meanwhile are kept by the composer key buffer, which only the plain composer takes them from.
 */
export function slicesRoomComposer(): boolean {
    return isSlicedRoomSwitch() && !SettingsStore.getValue("feature_wysiwyg_composer");
}

/**
 * Forget the value read, for tests that change the lab.
 * @knipignore - exported for tests
 */
export function resetSlicedRoomSwitch(): void {
    enabled = undefined;
}
