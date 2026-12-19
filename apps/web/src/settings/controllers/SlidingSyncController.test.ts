// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

// The settings first: they create this controller as they load, so importing it first would find it unfinished.
import SettingsStore from "../SettingsStore";
import SlidingSyncController from "./SlidingSyncController";
import { SettingLevel } from "../SettingLevel";
import PlatformPeg from "../../PlatformPeg";
import type BasePlatform from "../../BasePlatform";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { SlidingSyncManager } from "../../SlidingSyncManager";
import { SlidingSyncCache } from "../../sliding-sync/SlidingSyncCache";
import { ResumeSession } from "../../sliding-sync/ResumeSession";
import Modal from "../../Modal";

describe("SlidingSyncController", () => {
    let order: string[];
    let client: MatrixClient;

    beforeEach(() => {
        order = [];
        client = {
            getUserId: () => "@alice:example.org",
            getDeviceId: () => "DEVICE",
            store: { deleteAllData: vi.fn(async () => void order.push("delete sync store")) },
            stopClient: () => order.push("stop"),
        } as unknown as MatrixClient;
        vi.spyOn(MatrixClientPeg, "get").mockReturnValue(client);
        vi.spyOn(ResumeSession.instance, "invalidate").mockImplementation(async () => void order.push("fence"));
        vi.spyOn(SlidingSyncCache, "deleteAll").mockImplementation(async () => void order.push("delete saved rooms"));
        vi.spyOn(PlatformPeg, "get").mockReturnValue({
            reload: () => order.push("reload"),
        } as unknown as BasePlatform);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        SlidingSyncManager.serverSupportsSlidingSync = false;
    });

    describe("turned off", () => {
        it("deletes the rooms sliding sync saved, then reloads, keeping what regular sync saved", async () => {
            await new SlidingSyncController().onChange(SettingLevel.DEVICE, null, false);
            // The sync store also holds outgoing to-device messages, which must not be lost.
            expect(client.store.deleteAllData).not.toHaveBeenCalled();
            expect(order).toEqual(["fence", "delete saved rooms", "reload"]);
        });

        it("still reloads when deleting the saved rooms fails", async () => {
            vi.mocked(SlidingSyncCache.deleteAll).mockRejectedValue(new Error("blocked"));
            await new SlidingSyncController().onChange(SettingLevel.DEVICE, null, false);
            expect(order).toEqual(["fence", "reload"]);
        });
    });

    it("only fences the saved position and reloads when turned on", async () => {
        await new SlidingSyncController().onChange(SettingLevel.DEVICE, null, true);
        expect(ResumeSession.instance.invalidate).toHaveBeenCalledWith("@alice:example.org", "DEVICE", undefined);
        expect(order).toEqual(["fence", "reload"]);
    });

    it.each([true, false])(
        "stops syncing and says so, rather than reload, when the saved position cannot be fenced (turned on: %s)",
        async (on) => {
            vi.mocked(ResumeSession.instance.invalidate).mockRejectedValue(new Error("blocked"));
            const createDialog = vi.spyOn(Modal, "createDialog").mockReturnValue(undefined as never);
            vi.spyOn(SlidingSyncManager.instance, "shutdown").mockImplementation(
                async () => void order.push("shutdown"),
            );
            await new SlidingSyncController().onChange(SettingLevel.DEVICE, null, on);
            // The position stays trusted: a reload would sync past it.
            expect(order).toEqual(["shutdown", "stop"]);
            expect(createDialog).toHaveBeenCalledOnce();
        },
    );

    describe("settingDisabled", () => {
        const withSetting = (on: boolean): void => {
            vi.spyOn(SettingsStore, "getValue").mockImplementation(
                (name) => name === "feature_simplified_sliding_sync" && on,
            );
        };

        it("can always be turned off, even where the server offers no sliding sync", () => {
            withSetting(true);
            SlidingSyncManager.serverSupportsSlidingSync = false;
            expect(new SlidingSyncController().settingDisabled).toBe(false);
        });

        it("can be turned on only where the server offers sliding sync", () => {
            withSetting(false);
            SlidingSyncManager.serverSupportsSlidingSync = false;
            expect(new SlidingSyncController().settingDisabled).toEqual(expect.any(String));
            SlidingSyncManager.serverSupportsSlidingSync = true;
            expect(new SlidingSyncController().settingDisabled).toBe(false);
        });
    });
});
