/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import {
    ACCOUNT_DATA_KEY_M_KEY_BACKUP,
    ACCOUNT_DATA_KEY_M_KEY_BACKUP_DISABLED_UNSTABLE,
    RECOVERY_ACCOUNT_DATA_KEY,
} from "../../device-listener";

/** The account data that remembers what the person did with the recovery kit, on every device they use. */
export const RECOVERY_KIT_ACCOUNT_DATA_TYPE = "im.aetherspace.recovery_kit";

/** How long "Remind me later" puts the kit off for. */
export const RECOVERY_KIT_SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * What the person did with the recovery kit:
 * - `done`: they saved a recovery key and recovery is on;
 * - `later`: they put it off until `until` (ms since the epoch).
 * No record means the kit has not been offered yet.
 */
export type RecoveryKitRecord = { state: "done" } | { state: "later"; until: number };

declare module "matrix-js-sdk/src/types" {
    export interface AccountDataEvents {
        [RECOVERY_KIT_ACCOUNT_DATA_TYPE]: Partial<{ state: string; until: number }>;
    }
}

/** The person's recovery kit record, as last synced. */
export function readRecoveryKitRecord(client: MatrixClient): RecoveryKitRecord | null {
    const content = client.getAccountData(RECOVERY_KIT_ACCOUNT_DATA_TYPE)?.getContent();
    if (content?.state === "done") return { state: "done" };
    if (content?.state === "later" && typeof content.until === "number")
        return { state: "later", until: content.until };
    return null;
}

export async function writeRecoveryKitRecord(client: MatrixClient, record: RecoveryKitRecord): Promise<void> {
    await client.setAccountData(RECOVERY_KIT_ACCOUNT_DATA_TYPE, record);
}

/**
 * Whether the kit, rather than Element's "Set up recovery" notice, speaks for recovery: true until the person has
 * saved a key through the kit. The kit asks after their first conversation, and again after "Remind me later".
 */
export function kitHoldsRecoveryNotice(client: MatrixClient): boolean {
    return readRecoveryKitRecord(client)?.state !== "done";
}

/** Whether the person turned key backup off on purpose, read as Element's device listener reads it. */
async function keyBackupTurnedOff(client: MatrixClient): Promise<boolean> {
    const keyBackup = await client.getAccountDataFromServer(ACCOUNT_DATA_KEY_M_KEY_BACKUP);
    if (keyBackup) return keyBackup.enabled === false;
    const unstable = await client.getAccountDataFromServer(ACCOUNT_DATA_KEY_M_KEY_BACKUP_DISABLED_UNSTABLE);
    return !!unstable?.disabled;
}

/**
 * Whether to offer the recovery kit now. It is offered when:
 * - the person has not saved a key through the kit, and has not put it off until later than `now`;
 * - they have not turned recovery or key backup off on purpose;
 * - the account has no recovery key yet (making one would replace an existing key, which could lock them out of
 *   messages that only the old key opens);
 * - this device holds the keys that prove who the person is, so that the recovery key can keep them.
 */
export async function shouldOfferRecoveryKit(client: MatrixClient, now: number): Promise<boolean> {
    const record = readRecoveryKitRecord(client);
    if (record?.state === "done") return false;
    if (record?.state === "later" && now < record.until) return false;

    const crypto = client.getCrypto();
    if (!crypto) return false;

    const recovery = await client.getAccountDataFromServer(RECOVERY_ACCOUNT_DATA_KEY);
    if (recovery?.enabled === false) return false;
    if (await keyBackupTurnedOff(client)) return false;

    if (await client.secretStorage.hasKey()) return false;
    return await crypto.isCrossSigningReady();
}
