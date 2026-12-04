/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/src/logger";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import {
    CryptoEvent,
    type ShowSasCallbacks,
    type VerificationRequest,
    type Verifier,
    VerificationPhase,
    VerificationRequestEvent,
    VerifierEvent,
} from "matrix-js-sdk/src/crypto-api";
import {
    BaseViewModel,
    type ArrivalUnlockViewModel as ArrivalUnlockViewModelInterface,
    type ArrivalUnlockViewSnapshot,
} from "@element-hq/web-shared-components";

import { Phase, SetupEncryptionStore } from "../../stores/SetupEncryptionStore";
import { WrongSecretStorageKeyError } from "../../SecurityManager";
import SdkConfig from "../../SdkConfig";
import Modal from "../../Modal";
import { ResetIdentityDialog } from "../../components/views/dialogs/ResetIdentityDialog";
import dispatcher from "../../dispatcher/dispatcher";

/** How often to look again for the account's keys once the devices have agreed. */
const TRUST_CHECK_MS = 1000;

export interface ArrivalUnlockViewModelProps {
    client: MatrixClient;
    /** Unlocking is over, done or put off: the app carries on. */
    onFinished: () => void;
    /** The store that follows confirming this device; the shared one by default. */
    store?: SetupEncryptionStore;
}

/**
 * Drives {@link ArrivalUnlockPanel}: confirming a new device with another device (by comparing emoji) or with the
 * recovery key, so the keys to the person's encrypted history come to it. Follows the same store as Element's
 * "Confirm your identity" screen, which the arrival shows in its place.
 */
export class ArrivalUnlockViewModel
    extends BaseViewModel<ArrivalUnlockViewSnapshot, ArrivalUnlockViewModelProps>
    implements ArrivalUnlockViewModelInterface
{
    private readonly store: SetupEncryptionStore;
    private request: VerificationRequest | null = null;
    private verifier: Verifier | null = null;
    private sas: ShowSasCallbacks | null = null;
    /** Requests already finished with here, which the store may still hold for a moment. */
    private readonly doneWith = new WeakSet<VerificationRequest>();
    private startingSas = false;
    private ended = false;
    private trustTimer: ReturnType<typeof setInterval> | null = null;

    public constructor(props: ArrivalUnlockViewModelProps) {
        super(props, {
            step: "loading",
            canUseDevice: false,
            canUseKey: false,
            canSkip: !SdkConfig.get("force_verification"),
            checkingKey: false,
            emoji: [],
        });
        this.store = props.store ?? SetupEncryptionStore.sharedInstance();
        this.store.start();
        this.store.on("update", this.onStoreUpdate);
        this.disposables.track(() => {
            this.store.off("update", this.onStoreUpdate);
            this.leaveRequest(true);
            this.store.stop();
            this.stopWatchingTrust();
        });
        this.onStoreUpdate();
    }

    private readonly onStoreUpdate = (): void => {
        const { phase } = this.store;
        if (phase === Phase.Finished) {
            this.end();
            return;
        }
        if (phase === Phase.Done) {
            this.leaveRequest(false);
            this.snapshot.merge({ step: "unlocked", checkingKey: false, deviceProblem: undefined });
            return;
        }
        if (phase === Phase.Intro) {
            this.snapshot.merge({
                canUseDevice: !!this.store.hasDevicesToVerifyAgainst,
                canUseKey: !!this.store.keyInfo,
            });
            if (this.snapshot.current.step === "loading") this.snapshot.merge({ step: "choose" });
        }
        // The person started from their other device: follow that request.
        const incoming = this.store.verificationRequest;
        if (incoming && incoming !== this.request && !this.doneWith.has(incoming)) this.followRequest(incoming);
    };

    private end(): void {
        if (this.ended) return;
        this.ended = true;
        this.props.onFinished();
    }

    public useDevice = async (): Promise<void> => {
        this.snapshot.merge({ step: "device", deviceProblem: undefined, emoji: [] });
        try {
            const request = await this.props.client.getCrypto()!.requestOwnUserVerification();
            if (this.isDisposed || this.snapshot.current.step !== "device") {
                void request.cancel();
                return;
            }
            this.followRequest(request);
        } catch (error) {
            logger.warn("Arrival: could not ask the other devices", error);
            this.snapshot.merge({ step: "choose", deviceProblem: "cancelled" });
        }
    };

    private followRequest(request: VerificationRequest): void {
        this.leaveRequest(true);
        this.request = request;
        request.on(VerificationRequestEvent.Change, this.onRequestChange);
        const { step } = this.snapshot.current;
        if (step === "loading" || step === "choose") this.snapshot.merge({ step: "device", deviceProblem: undefined });
        this.onRequestChange();
    }

    /** Stops following the current request, cancelling it first if asked and it is still going. */
    private leaveRequest(cancel: boolean): void {
        const request = this.request;
        if (request) {
            request.off(VerificationRequestEvent.Change, this.onRequestChange);
            this.doneWith.add(request);
            const over = request.phase === VerificationPhase.Done || request.phase === VerificationPhase.Cancelled;
            if (cancel && !over) void request.cancel().catch((e) => logger.info("Arrival: cancelling failed", e));
        }
        this.verifier?.off(VerifierEvent.ShowSas, this.onShowSas);
        this.request = null;
        this.verifier = null;
        this.sas = null;
        this.startingSas = false;
    }

    private readonly onRequestChange = (): void => {
        const request = this.request;
        if (!request) return;
        if (request.phase === VerificationPhase.Ready && !request.verifier && !this.startingSas) {
            // Both devices are ready: compare emoji, which every Matrix app offers.
            this.startingSas = true;
            request.startVerification("m.sas.v1").then(
                (verifier) => this.followVerifier(verifier),
                (error) => logger.warn("Arrival: could not start comparing emoji", error),
            );
        } else if (request.phase === VerificationPhase.Started && request.verifier) {
            this.followVerifier(request.verifier);
        } else if (request.phase === VerificationPhase.Done) {
            this.snapshot.merge({ step: "unlocking" });
            this.watchTrust();
        } else if (request.phase === VerificationPhase.Cancelled) {
            const mismatch = request.cancellationCode === "m.mismatched_sas";
            this.leaveRequest(false);
            if (this.snapshot.current.step !== "unlocked") {
                this.snapshot.merge({ step: "choose", deviceProblem: mismatch ? "mismatch" : "cancelled", emoji: [] });
            }
        }
    };

    private followVerifier(verifier: Verifier): void {
        if (this.verifier === verifier || this.isDisposed) return;
        this.verifier?.off(VerifierEvent.ShowSas, this.onShowSas);
        this.verifier = verifier;
        verifier.on(VerifierEvent.ShowSas, this.onShowSas);
        verifier.verify().catch((error) => logger.info("Arrival: comparing emoji ended", error));
        const sas = verifier.getShowSasCallbacks();
        if (sas) this.onShowSas(sas);
    }

    private readonly onShowSas = (sas: ShowSasCallbacks): void => {
        this.sas = sas;
        const emoji = sas.sas.emoji?.map(([symbol]) => symbol) ?? [];
        this.snapshot.merge({ step: "compare", emoji });
    };

    /**
     * The devices agreed: wait for the account's keys to arrive and be trusted. The store only notices a change in
     * trust, which can come before the keys do, and doesn't follow requests made from here, so look again on every
     * change in trust and every second until it's done.
     */
    private watchTrust(): void {
        if (this.trustTimer || this.isDisposed) return;
        this.trustTimer = setInterval(this.checkTrusted, TRUST_CHECK_MS);
        this.props.client.on(CryptoEvent.UserTrustStatusChanged, this.checkTrusted);
        void this.checkTrusted();
    }

    private stopWatchingTrust(): void {
        if (!this.trustTimer) return;
        clearInterval(this.trustTimer);
        this.trustTimer = null;
        this.props.client.off(CryptoEvent.UserTrustStatusChanged, this.checkTrusted);
    }

    private readonly checkTrusted = async (): Promise<void> => {
        if (this.isDisposed || this.snapshot.current.step !== "unlocking") {
            this.stopWatchingTrust();
            return;
        }
        const trusted = await this.props.client.getCrypto()?.getCrossSigningKeyId();
        if (trusted && !this.isDisposed && this.snapshot.current.step === "unlocking") {
            this.stopWatchingTrust();
            this.snapshot.merge({ step: "unlocked" });
        }
    };

    public confirmEmoji = (): void => {
        this.snapshot.merge({ step: "unlocking" });
        this.watchTrust();
        this.sas?.confirm().catch((error) => {
            logger.warn("Arrival: confirming the emoji failed", error);
        });
    };

    public rejectEmoji = (): void => {
        this.sas?.mismatch();
        this.leaveRequest(false);
        this.snapshot.merge({ step: "choose", deviceProblem: "mismatch", emoji: [] });
    };

    public useKey = (): void => {
        this.snapshot.merge({ step: "key", keyError: undefined, deviceProblem: undefined });
    };

    public submitKey = async (key: string): Promise<void> => {
        if (this.snapshot.current.checkingKey) return;
        this.snapshot.merge({ checkingKey: true, keyError: undefined });
        try {
            await this.store.usePassPhrase(key);
            // Unlocking moves the store on to done, unless the account's own keys still aren't trusted.
            if (!this.isDisposed && this.snapshot.current.step === "key") {
                this.snapshot.merge({ checkingKey: false, keyError: "failed" });
            }
        } catch (error) {
            if (this.isDisposed) return;
            const wrong = error instanceof WrongSecretStorageKeyError;
            if (!wrong) logger.warn("Arrival: unlocking with the recovery key failed", error);
            this.snapshot.merge({ checkingKey: false, keyError: wrong ? "wrong" : "failed" });
        }
    };

    public back = (): void => {
        this.leaveRequest(true);
        this.snapshot.merge({ step: "choose", keyError: undefined, emoji: [] });
    };

    public cantConfirm = (): void => {
        Modal.createDialog(ResetIdentityDialog, {
            onReset: () => this.store.done(),
            onSignOut: () => dispatcher.dispatch({ action: "logout" }),
            variant: this.store.lostKeys() ? "no_verification_method" : "confirm",
        });
    };

    public skip = (): void => {
        this.snapshot.merge({ step: "confirm_skip" });
    };

    public confirmSkip = (): void => {
        this.store.skipConfirm();
    };

    public finish = (): void => {
        if (this.store.phase === Phase.Finished) this.end();
        else this.store.done();
    };
}
