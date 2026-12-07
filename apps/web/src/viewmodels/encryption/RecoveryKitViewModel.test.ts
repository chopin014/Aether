/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { type CryptoApi, type GeneratedSecretStorageKey } from "matrix-js-sdk/src/crypto-api";
import { copyPlainTextToClipboard } from "@element-hq/element-web-shared-utils";
import FileSaver from "file-saver";

import { RECOVERY_KIT_FILE_NAME, RecoveryKitViewModel } from "./RecoveryKitViewModel";
import { RECOVERY_KIT_ACCOUNT_DATA_TYPE, RECOVERY_KIT_SNOOZE_MS } from "./recoveryKitRecord";
import { DeviceListener } from "../../device-listener";
import { resetKeyBackupAndWait } from "../../utils/crypto/resetKeyBackup";
import { initialiseDehydrationIfEnabled } from "../../utils/device/dehydration";

vi.mock("@element-hq/element-web-shared-utils", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@element-hq/element-web-shared-utils")>()),
    copyPlainTextToClipboard: vi.fn(async () => true),
}));
vi.mock("file-saver", () => ({ default: { saveAs: vi.fn() } }));
vi.mock("../../utils/crypto/resetKeyBackup", () => ({ resetKeyBackupAndWait: vi.fn(async () => {}) }));
vi.mock("../../utils/device/dehydration", () => ({ initialiseDehydrationIfEnabled: vi.fn(async () => {}) }));
vi.mock("../../i18n/settings", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../i18n/settings")>()),
    getUserLanguage: () => "en-GB",
}));

const NOW = Date.UTC(2026, 11, 4, 12);
const ENCODED = "EsTc 7nQ2 PGiF wKEA h9Lm 3RxV bZ4u YqJd 8sWe Nf6k Tc2H pM5r";
const KEY = { privateKey: new Uint8Array(32), encodedPrivateKey: ENCODED } as GeneratedSecretStorageKey;

describe("RecoveryKitViewModel", () => {
    let client: MatrixClient;
    let crypto: { createRecoveryKeyFromPassphrase: Mock; bootstrapSecretStorage: Mock };
    let onFinished: Mock<() => void>;
    let needsBackupReset: boolean;

    beforeEach(() => {
        crypto = {
            createRecoveryKeyFromPassphrase: vi.fn(async () => KEY),
            bootstrapSecretStorage: vi.fn(async () => {}),
        };
        client = {
            getSafeUserId: () => "@maya:matrix.org",
            getCrypto: () => crypto as unknown as CryptoApi,
            setAccountData: vi.fn(async () => ({})),
        } as unknown as MatrixClient;
        onFinished = vi.fn();
        needsBackupReset = false;
        vi.spyOn(DeviceListener.sharedInstance(), "keyStorageOutOfSyncNeedsBackupReset").mockImplementation(
            async () => needsBackupReset,
        );
        vi.spyOn(DeviceListener.sharedInstance(), "whilePaused").mockImplementation(async (fn) => fn());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.clearAllMocks();
    });

    const create = (): RecoveryKitViewModel => new RecoveryKitViewModel({ client, onFinished, now: () => NOW });

    it("starts with the offer, for the person's account", () => {
        expect(create().getSnapshot()).toEqual({
            step: "intro",
            userId: "@maya:matrix.org",
            dateLabel: "",
            copied: false,
            savedFile: false,
        });
    });

    it("makes the key and hands it over with the day it was made", async () => {
        const vm = create();
        const made = vm.makeKey();
        expect(vm.getSnapshot().step).toBe("creating");
        await made;
        expect(vm.getSnapshot()).toMatchObject({ step: "kit", recoveryKey: ENCODED, dateLabel: "4 Dec 2026" });
        // Nothing is turned on until the person has saved the key.
        expect(crypto.bootstrapSecretStorage).not.toHaveBeenCalled();
    });

    it("copies the key, and says so for a moment", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const vm = create();
        await vm.makeKey();
        await vm.copy();
        expect(copyPlainTextToClipboard).toHaveBeenCalledWith(ENCODED);
        expect(vm.getSnapshot().copied).toBe(true);
        await vi.advanceTimersByTimeAsync(2500);
        expect(vm.getSnapshot().copied).toBe(false);
    });

    it("does not claim a copy that failed", async () => {
        vi.mocked(copyPlainTextToClipboard).mockResolvedValueOnce(false);
        const vm = create();
        await vm.makeKey();
        await vm.copy();
        expect(vm.getSnapshot().copied).toBe(false);
    });

    it("saves the key as a text file that explains it", async () => {
        const vm = create();
        await vm.makeKey();
        vm.saveFile();
        const [blob, name] = vi.mocked(FileSaver.saveAs).mock.calls[0] as [Blob, string];
        expect(name).toBe(RECOVERY_KIT_FILE_NAME);
        const text = await blob.text();
        expect(text).toContain(ENCODED);
        expect(text).toContain("@maya:matrix.org");
        expect(text).toContain("4 Dec 2026");
        expect(vm.getSnapshot().savedFile).toBe(true);
    });

    it("turns recovery on with the saved key, as Element's settings do", async () => {
        needsBackupReset = true;
        const vm = create();
        await vm.makeKey();
        const confirmed = vm.confirm();
        expect(vm.getSnapshot().step).toBe("confirming");
        await confirmed;

        expect(crypto.bootstrapSecretStorage).toHaveBeenCalledWith({
            setupNewSecretStorage: true,
            createSecretStorageKey: expect.any(Function),
        });
        const { createSecretStorageKey } = crypto.bootstrapSecretStorage.mock.calls[0][0];
        expect(await createSecretStorageKey()).toBe(KEY);
        expect(resetKeyBackupAndWait).toHaveBeenCalledWith(crypto);
        expect(initialiseDehydrationIfEnabled).toHaveBeenCalledWith(client, { createNewKey: true });
        expect(client.setAccountData).toHaveBeenCalledWith("io.element.recovery", { enabled: true });
        expect(client.setAccountData).toHaveBeenCalledWith(RECOVERY_KIT_ACCOUNT_DATA_TYPE, { state: "done" });
        expect(vm.getSnapshot().step).toBe("done");

        vm.close();
        expect(onFinished).toHaveBeenCalled();
    });

    it("keeps the backup there is when this device can open it", async () => {
        const vm = create();
        await vm.makeKey();
        await vm.confirm();
        expect(resetKeyBackupAndWait).not.toHaveBeenCalled();
    });

    it("offers to try making the key again when it fails", async () => {
        crypto.createRecoveryKeyFromPassphrase.mockRejectedValueOnce(new Error("no"));
        const vm = create();
        await vm.makeKey();
        expect(vm.getSnapshot().step).toBe("error");
        vm.retry();
        await vi.waitFor(() => expect(vm.getSnapshot().step).toBe("kit"));
    });

    it("tries turning recovery on again with the same key when that fails", async () => {
        crypto.bootstrapSecretStorage.mockRejectedValueOnce(new Error("offline"));
        const vm = create();
        await vm.makeKey();
        await vm.confirm();
        expect(vm.getSnapshot()).toMatchObject({ step: "error", recoveryKey: ENCODED });
        vm.retry();
        await vi.waitFor(() => expect(vm.getSnapshot().step).toBe("done"));
        expect(crypto.createRecoveryKeyFromPassphrase).toHaveBeenCalledTimes(1);
    });

    it("puts the kit off for a few days when asked to remind later", () => {
        const vm = create();
        vm.remindLater();
        expect(client.setAccountData).toHaveBeenCalledWith(RECOVERY_KIT_ACCOUNT_DATA_TYPE, {
            state: "later",
            until: NOW + RECOVERY_KIT_SNOOZE_MS,
        });
        expect(onFinished).toHaveBeenCalled();
    });

    it("does not leave while recovery is being turned on", async () => {
        const vm = create();
        await vm.makeKey();
        const confirmed = vm.confirm();
        vm.remindLater();
        expect(onFinished).not.toHaveBeenCalled();
        await confirmed;
    });
});
