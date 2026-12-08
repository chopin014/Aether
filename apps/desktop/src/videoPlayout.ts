import type { CommandLine } from "electron";

/**
 * Chromium's field trial that shows each received video frame as soon as it is decoded: no smoothing buffer, and no
 * waiting to pace frames. Without it a frame waits 5 to 20 milliseconds before it is shown, which remote play feels on
 * every move. The cost is that a network with uneven delivery shows uneven motion rather than late, smooth motion.
 */
export const ZERO_PLAYOUT_DELAY_TRIAL = "WebRTC-ForcePlayoutDelay/min_ms:0,max_ms:0/";

/**
 * Turns on {@link ZERO_PLAYOUT_DELAY_TRIAL} for the app's calls, keeping any field trials already given on the
 * command line. One given there for the playout delay already wins.
 */
export function configureVideoPlayout(commandLine: CommandLine): void {
    const trials = commandLine.getSwitchValue("force-fieldtrials");
    if (trials.includes("WebRTC-ForcePlayoutDelay/")) return;
    const separator = trials && !trials.endsWith("/") ? "/" : "";
    commandLine.appendSwitch("force-fieldtrials", trials + separator + ZERO_PLAYOUT_DELAY_TRIAL);
}
