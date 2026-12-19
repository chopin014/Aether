// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

// The settings first: they create this controller as they load, so importing it first would find it unfinished.
import SettingsStore from "../SettingsStore";
import { SlidingSyncResumeController } from "./SlidingSyncResumeController";
import { SettingLevel } from "../SettingLevel";
import PlatformPeg from "../../PlatformPeg";
import type BasePlatform from "../../BasePlatform";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { ResumeSession } from "../../sliding-sync/ResumeSession";
import { SETTINGS } from "../Settings";

describe("SlidingSyncResumeController", () => {
    let order: string[];

    beforeEach(() => {
        order = [];
        vi.spyOn(MatrixClientPeg, "get").mockReturnValue({
            getUserId: () => "@alice:example.org",
            getDeviceId: () => "DEVICE",
        } as unknown as MatrixClient);
        vi.spyOn(ResumeSession.instance, "invalidate").mockImplementation(async () => void order.push("fence"));
        vi.spyOn(PlatformPeg, "get").mockReturnValue({
            reload: () => order.push("reload"),
        } as unknown as BasePlatform);
    });

    afterEach(() => vi.restoreAllMocks());

    it("is off by default and kept for this device only", () => {
        const setting = SETTINGS["feature_sliding_sync_resume"];
        expect(setting.default).toBe(false);
        expect(setting.supportedLevels).toEqual([SettingLevel.DEVICE]);
        expect(SettingsStore.getValue("feature_sliding_sync_resume")).toBe(false);
    });

    it("fences the saved position, then reloads, when turned off", async () => {
        await new SlidingSyncResumeController().onChange(SettingLevel.DEVICE, null, false);
        expect(ResumeSession.instance.invalidate).toHaveBeenCalledWith("@alice:example.org", "DEVICE", undefined);
        expect(order).toEqual(["fence", "reload"]);
    });

    it("still reloads when the saved position cannot be fenced", async () => {
        vi.mocked(ResumeSession.instance.invalidate).mockRejectedValue(new Error("blocked"));
        await new SlidingSyncResumeController().onChange(SettingLevel.DEVICE, null, false);
        expect(order).toEqual(["reload"]);
    });

    it("only reloads when turned on", async () => {
        await new SlidingSyncResumeController().onChange(SettingLevel.DEVICE, null, true);
        expect(order).toEqual(["reload"]);
    });

    describe("settingDisabled", () => {
        const withSettings = (resume: boolean, slidingSync: boolean): void => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation((name) =>
                name === "feature_sliding_sync_resume"
                    ? resume
                    : name === "feature_simplified_sliding_sync" && slidingSync,
            );
        };

        it("cannot be turned on without sliding sync", () => {
            withSettings(false, false);
            expect(new SlidingSyncResumeController().settingDisabled).toEqual(expect.any(String));
        });

        it.each([
            [false, true],
            [true, false],
        ])("is enabled when on (%s) or with sliding sync (%s)", (resume, slidingSync) => {
            withSettings(resume, slidingSync);
            expect(new SlidingSyncResumeController().settingDisabled).toBe(false);
        });
    });
});
