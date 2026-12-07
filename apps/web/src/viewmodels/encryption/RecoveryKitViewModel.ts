/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
    BaseViewModel,
    type RecoveryKitStep,
    type RecoveryKitViewModel as RecoveryKitViewModelInterface,
    type RecoveryKitViewSnapshot,
} from "@element-hq/web-shared-components";
import { copyPlainTextToClipboard } from "@element-hq/element-web-shared-utils";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { type GeneratedSecretStorageKey } from "matrix-js-sdk/src/crypto-api";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";
import FileSaver from "file-saver";

import { DeviceListener, RECOVERY_ACCOUNT_DATA_KEY } from "../../device-listener";
import { withSecretStorageKeyCache } from "../../SecurityManager";
import { resetKeyBackupAndWait } from "../../utils/crypto/resetKeyBackup";
import { initialiseDehydrationIfEnabled } from "../../utils/device/dehydration";
import { getUserLanguage } from "../../i18n/settings";
import { _t } from "../../languageHandler";
import { RECOVERY_KIT_SNOOZE_MS, writeRecoveryKitRecord } from "./recoveryKitRecord";

const logger = rootLogger.getChild("RecoveryKit");

/** The name of the file "Save as file" writes. */
export const RECOVERY_KIT_FILE_NAME = "aether-recovery-key.txt";

/** How long "Copied" shows before the button reads "Copy" again. */
const COPIED_MS = 2400;

export interface RecoveryKitViewModelProps {
    client: MatrixClient;
    /** Closes the kit. */
    onFinished: () => void;
    /** The time now, in ms since the epoch; for tests. */
    now?: () => number;
}

/**
 * The recovery kit: makes a recovery key, hands it over to copy or save, and once the person has saved it, turns
 * recovery on with it, as Element's "Set up recovery" settings do.
 */
export class RecoveryKitViewModel
    extends BaseViewModel<RecoveryKitViewSnapshot, RecoveryKitViewModelProps>
    implements RecoveryKitViewModelInterface
{
    private key?: GeneratedSecretStorageKey;
    /** The step to go back to when the person tries again after an error. */
    private failedStep?: RecoveryKitStep;
    private copiedTimer?: number;

    public constructor(props: RecoveryKitViewModelProps) {
        super(props, {
            step: "intro",
            userId: props.client.getSafeUserId(),
            dateLabel: "",
            copied: false,
            savedFile: false,
        });
        this.disposables.track(() => window.clearTimeout(this.copiedTimer));
    }

    private get now(): number {
        return this.props.now?.() ?? Date.now();
    }

    public makeKey = async (): Promise<void> => {
        if (this.snapshot.current.step !== "intro" && this.snapshot.current.step !== "error") return;
        this.snapshot.merge({ step: "creating" });
        try {
            const crypto = this.props.client.getCrypto();
            if (!crypto) throw new Error("End-to-end encryption is not available");
            this.key = await crypto.createRecoveryKeyFromPassphrase();
            if (this.isDisposed) return;
            this.snapshot.merge({
                step: "kit",
                // encodedPrivateKey is always set for a key made without a passphrase; the SDK's type is wider.
                recoveryKey: this.key.encodedPrivateKey!,
                dateLabel: new Intl.DateTimeFormat(getUserLanguage(), {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                }).format(new Date(this.now)),
            });
        } catch (e) {
            logger.error("Could not make a recovery key", e);
            this.fail("creating");
        }
    };

    public copy = async (): Promise<void> => {
        const key = this.snapshot.current.recoveryKey;
        if (!key || !(await copyPlainTextToClipboard(key)) || this.isDisposed) return;
        this.snapshot.merge({ copied: true });
        window.clearTimeout(this.copiedTimer);
        this.copiedTimer = window.setTimeout(() => this.snapshot.merge({ copied: false }), COPIED_MS);
    };

    public saveFile = (): void => {
        const { recoveryKey, userId, dateLabel } = this.snapshot.current;
        if (!recoveryKey) return;
        const text = _t("encryption|recovery_kit_file", { userId, date: dateLabel, key: recoveryKey });
        FileSaver.saveAs(new Blob([text + "\n"], { type: "text/plain;charset=utf-8" }), RECOVERY_KIT_FILE_NAME);
        this.snapshot.merge({ savedFile: true });
    };

    public confirm = async (): Promise<void> => {
        const key = this.key;
        if (!key || (this.snapshot.current.step !== "kit" && this.snapshot.current.step !== "error")) return;
        this.snapshot.merge({ step: "confirming" });
        const { client } = this.props;
        try {
            const crypto = client.getCrypto();
            if (!crypto) throw new Error("End-to-end encryption is not available");
            const deviceListener = DeviceListener.sharedInstance();
            // Asked before pausing: the device listener cannot see the backup while it is paused. True when there is
            // no backup, or this device cannot open the one there is, unless the person turned backup off.
            const needsBackupReset = await deviceListener.keyStorageOutOfSyncNeedsBackupReset(true);
            logger.debug(`Turning recovery on; needsBackupReset: ${needsBackupReset}`);
            await deviceListener.whilePaused(async () => {
                // The cache spares the person being asked for the key that is being set up.
                await withSecretStorageKeyCache(async () => {
                    await crypto.bootstrapSecretStorage({
                        setupNewSecretStorage: true,
                        createSecretStorageKey: async () => key,
                    });
                    if (needsBackupReset) await resetKeyBackupAndWait(crypto);
                    await initialiseDehydrationIfEnabled(client, { createNewKey: true });
                });
            });
            // Recorded as Element records it, so its settings show recovery as on.
            await client.setAccountData(RECOVERY_ACCOUNT_DATA_KEY, { enabled: true });
            await writeRecoveryKitRecord(client, { state: "done" });
            if (this.isDisposed) return;
            this.snapshot.merge({ step: "done" });
        } catch (e) {
            logger.error("Could not turn recovery on", e);
            this.fail("confirming");
        }
    };

    public remindLater = (): void => {
        const { step } = this.snapshot.current;
        if (step !== "intro" && step !== "kit" && step !== "error") return;
        void writeRecoveryKitRecord(this.props.client, {
            state: "later",
            until: this.now + RECOVERY_KIT_SNOOZE_MS,
        }).catch((e) => logger.warn("Could not remember to remind later", e));
        this.props.onFinished();
    };

    public retry = (): void => {
        if (this.snapshot.current.step !== "error") return;
        if (this.failedStep === "confirming") void this.confirm();
        else void this.makeKey();
    };

    public close = (): void => {
        this.props.onFinished();
    };

    private fail(step: RecoveryKitStep): void {
        if (this.isDisposed) return;
        this.failedStep = step;
        this.snapshot.merge({ step: "error" });
    }
}
