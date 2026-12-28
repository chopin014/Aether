// @vitest-environment happy-dom

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "test-utils-rtl";
import { Root } from "@vector-im/compound-web";
import { mockPlatformPeg, stubClient, unmockPlatformPeg } from "test-utils";

import BasePlatform from "../../../../../BasePlatform";
import { SettingLevel } from "../../../../../settings/SettingLevel";
import SettingsStore from "../../../../../settings/SettingsStore";
import { LinkPreviewSettings } from "./LinkPreviewSettings";

describe("<LinkPreviewSettings />", () => {
    beforeEach(() => {
        stubClient();
        mockPlatformPeg();
        vi.spyOn(BasePlatform.prototype, "canFetchLinkPreviews", "get").mockReturnValue(true);
    });
    afterEach(async () => {
        unmockPlatformPeg();
        vi.restoreAllMocks();
        await SettingsStore.setValue("encryptedLinkPreviews", null, SettingLevel.DEVICE, null);
        await SettingsStore.setValue("urlPreviewsEnabled", null, SettingLevel.DEVICE, null);
    });
    const choices = (): string[] => screen.queryAllByRole("radio").map((radio) => radio.id.split("_").at(-1)!);

    it("sends previews and asks before getting them, unless told otherwise", () => {
        render(<LinkPreviewSettings />, { wrapper: Root });
        expect(screen.getAllByRole("switch").map((s) => (s as HTMLInputElement).checked)).toEqual([true, true]);
        expect(choices()).toEqual(["ask", "device", "server", "never"]);
        expect(document.getElementById("mx_encrypted_link_previews_ask")).toBeChecked();
    });

    it("remembers another choice", async () => {
        render(<LinkPreviewSettings />, { wrapper: Root });
        await act(async () => document.getElementById("mx_encrypted_link_previews_never")!.click());
        expect(SettingsStore.getValue("encryptedLinkPreviews")).toBe("never");
        expect(document.getElementById("mx_encrypted_link_previews_never")).toBeChecked();
    });

    it("only offers what the platform can do", () => {
        vi.spyOn(BasePlatform.prototype, "canFetchLinkPreviews", "get").mockReturnValue(false);
        render(<LinkPreviewSettings />, { wrapper: Root });
        expect(screen.getAllByRole("switch")).toHaveLength(1);
        expect(choices()).toEqual(["ask", "server", "never"]);
    });

    it("has nothing to choose when previews are off", async () => {
        await SettingsStore.setValue("urlPreviewsEnabled", null, SettingLevel.DEVICE, false);
        render(<LinkPreviewSettings />, { wrapper: Root });
        expect(choices()).toEqual([]);
        expect(screen.getAllByRole("switch")).toHaveLength(1);
    });
});
