/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import { type MatrixClient, MatrixEvent } from "matrix-js-sdk/src/matrix";

import {
    kitHoldsRecoveryNotice,
    readRecoveryKitRecord,
    RECOVERY_KIT_ACCOUNT_DATA_TYPE,
    shouldOfferRecoveryKit,
    writeRecoveryKitRecord,
} from "./recoveryKitRecord";

const NOW = Date.UTC(2026, 11, 4);

interface ClientState {
    record?: object;
    recovery?: object;
    keyBackup?: object;
    keyBackupDisabledUnstable?: object;
    hasKey?: boolean;
    crossSigningReady?: boolean;
    crypto?: boolean;
}

function makeClient({
    record,
    recovery,
    keyBackup,
    keyBackupDisabledUnstable,
    hasKey = false,
    crossSigningReady = true,
    crypto = true,
}: ClientState = {}): MatrixClient {
    const server: Record<string, object | undefined> = {
        "io.element.recovery": recovery,
        "m.key_backup": keyBackup,
        "m.org.matrix.custom.backup_disabled": keyBackupDisabledUnstable,
    };
    return {
        getAccountData: vi.fn((type: string) =>
            type === RECOVERY_KIT_ACCOUNT_DATA_TYPE && record ? new MatrixEvent({ type, content: record }) : undefined,
        ),
        getAccountDataFromServer: vi.fn(async (type: string) => server[type] ?? null),
        setAccountData: vi.fn(async () => ({})),
        secretStorage: { hasKey: vi.fn(async () => hasKey) },
        getCrypto: () => (crypto ? { isCrossSigningReady: vi.fn(async () => crossSigningReady) } : undefined),
    } as unknown as MatrixClient;
}

describe("recoveryKitRecord", () => {
    it("reads what the person did with the kit, and ignores what it does not understand", () => {
        expect(readRecoveryKitRecord(makeClient())).toBeNull();
        expect(readRecoveryKitRecord(makeClient({ record: { state: "done" } }))).toEqual({ state: "done" });
        expect(readRecoveryKitRecord(makeClient({ record: { state: "later", until: 5 } }))).toEqual({
            state: "later",
            until: 5,
        });
        expect(readRecoveryKitRecord(makeClient({ record: { state: "later" } }))).toBeNull();
        expect(readRecoveryKitRecord(makeClient({ record: { state: "other" } }))).toBeNull();
    });

    it("writes the record to the account", async () => {
        const client = makeClient();
        await writeRecoveryKitRecord(client, { state: "done" });
        expect(client.setAccountData).toHaveBeenCalledWith(RECOVERY_KIT_ACCOUNT_DATA_TYPE, { state: "done" });
    });

    it("speaks for recovery until a key has been saved through it", () => {
        expect(kitHoldsRecoveryNotice(makeClient())).toBe(true);
        expect(kitHoldsRecoveryNotice(makeClient({ record: { state: "later", until: 1 } }))).toBe(true);
        expect(kitHoldsRecoveryNotice(makeClient({ record: { state: "done" } }))).toBe(false);
    });

    describe("shouldOfferRecoveryKit", () => {
        it("offers the kit to an account with no recovery key", async () => {
            expect(await shouldOfferRecoveryKit(makeClient(), NOW)).toBe(true);
        });

        it.each<[string, ClientState]>([
            ["the person saved a key through the kit", { record: { state: "done" } }],
            ["the person asked to be reminded later", { record: { state: "later", until: NOW + 1 } }],
            ["the person turned recovery off", { recovery: { enabled: false } }],
            ["the person turned key backup off", { keyBackup: { enabled: false } }],
            [
                "the person turned key backup off, as older apps record it",
                { keyBackupDisabledUnstable: { disabled: true } },
            ],
            ["the account already has a recovery key", { hasKey: true }],
            ["this device cannot prove who the person is", { crossSigningReady: false }],
            ["encryption is not available", { crypto: false }],
        ])("does not offer it when %s", async (_why, state) => {
            expect(await shouldOfferRecoveryKit(makeClient(state), NOW)).toBe(false);
        });

        it("offers it again once the reminder is due", async () => {
            expect(await shouldOfferRecoveryKit(makeClient({ record: { state: "later", until: NOW } }), NOW)).toBe(
                true,
            );
        });

        it("trusts key backup being on over the older record of it being off", async () => {
            const client = makeClient({ keyBackup: { enabled: true }, keyBackupDisabledUnstable: { disabled: true } });
            expect(await shouldOfferRecoveryKit(client, NOW)).toBe(true);
        });
    });
});
