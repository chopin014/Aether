import type { CommandLine } from "electron";
import { describe, expect, it, vi } from "vitest";

import { configureVideoPlayout, ZERO_PLAYOUT_DELAY_TRIAL } from "./videoPlayout.js";

function commandLineWith(trials: string): CommandLine {
    return { getSwitchValue: vi.fn(() => trials), appendSwitch: vi.fn() } as unknown as CommandLine;
}

describe("video playout", () => {
    it("shows received frames without delay", () => {
        const commandLine = commandLineWith("");
        configureVideoPlayout(commandLine);
        expect(commandLine.appendSwitch).toHaveBeenCalledWith("force-fieldtrials", ZERO_PLAYOUT_DELAY_TRIAL);
    });

    it("keeps field trials given on the command line", () => {
        const commandLine = commandLineWith("WebRTC-Foo/Enabled/");
        configureVideoPlayout(commandLine);
        expect(commandLine.appendSwitch).toHaveBeenCalledWith(
            "force-fieldtrials",
            "WebRTC-Foo/Enabled/" + ZERO_PLAYOUT_DELAY_TRIAL,
        );
    });

    it("completes a list given without its last separator", () => {
        const commandLine = commandLineWith("WebRTC-Foo/Enabled");
        configureVideoPlayout(commandLine);
        expect(commandLine.appendSwitch).toHaveBeenCalledWith(
            "force-fieldtrials",
            "WebRTC-Foo/Enabled/" + ZERO_PLAYOUT_DELAY_TRIAL,
        );
    });

    it("leaves a playout delay given on the command line alone", () => {
        const commandLine = commandLineWith("WebRTC-ForcePlayoutDelay/min_ms:20,max_ms:40/");
        configureVideoPlayout(commandLine);
        expect(commandLine.appendSwitch).not.toHaveBeenCalled();
    });
});
