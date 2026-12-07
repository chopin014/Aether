/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Modal from "../../../Modal";
import SettingsStore from "../../../settings/SettingsStore";
import { SettingLevel } from "../../../settings/SettingLevel";
import { askDirectShareConsent, confirmDirectShareSend, explainDirectShare } from "./DirectShareDialog";

describe("DirectShareDialog", () => {
    let consented: boolean;
    let answer: boolean | undefined;
    let createDialog: ReturnType<typeof vi.spyOn>;
    const items = [{ name: "Modpack", kind: "folder" as const, size: 1 }];

    beforeEach(() => {
        consented = false;
        answer = true;
        vi.spyOn(SettingsStore, "getValue").mockImplementation(((name: string) =>
            name === "directShare.consented" ? consented : undefined) as typeof SettingsStore.getValue);
        vi.spyOn(SettingsStore, "setValue").mockResolvedValue(undefined);
        createDialog = vi
            .spyOn(Modal, "createDialog")
            .mockImplementation(() => ({ finished: Promise.resolve([answer]), close: vi.fn() }) as any);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("explains direct sharing the first time, and remembers the answer", async () => {
        expect(await askDirectShareConsent({ mode: "download", sharerName: "Alice" })).toBe(true);

        expect(createDialog).toHaveBeenCalledWith(expect.anything(), {
            mode: "download",
            items: [],
            sharerName: "Alice",
            serverLimit: null,
        });
        expect(SettingsStore.setValue).toHaveBeenCalledWith("directShare.consented", null, SettingLevel.DEVICE, true);
    });

    it("does not ask again once agreed", async () => {
        consented = true;
        expect(await askDirectShareConsent({ mode: "send", items }, 10)).toBe(true);
        expect(createDialog).not.toHaveBeenCalled();
    });

    it("does not remember a no", async () => {
        answer = undefined;
        expect(await askDirectShareConsent({ mode: "send", items }, 10)).toBe(false);
        expect(SettingsStore.setValue).not.toHaveBeenCalled();
    });

    it("still asks before each send, like uploads do, without explaining again", async () => {
        consented = true;
        answer = false;
        expect(await confirmDirectShareSend(items, 10)).toBe(false);
        expect(createDialog).toHaveBeenCalledWith(expect.anything(), { mode: "send", items, serverLimit: 10 });
    });

    it("explains how it works on request", () => {
        explainDirectShare();
        expect(createDialog).toHaveBeenCalledWith(expect.anything(), { mode: "explain", items: [], serverLimit: null });
    });
});
