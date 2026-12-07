/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger as rootLogger } from "matrix-js-sdk/src/logger";

import defaultDispatcher from "../dispatcher/dispatcher";
import { type ActionPayload } from "../dispatcher/payloads";
import Modal from "../Modal";
import { CallStore } from "../stores/CallStore";
import { SDKContextClass } from "../contexts/SDKContextClass";
import { shouldOfferRecoveryKit } from "../viewmodels/encryption/recoveryKitRecord";

const logger = rootLogger.getChild("RecoveryKitPrompter");

/** How long after a message is sent the kit opens, so the person first sees their message land. */
export const RECOVERY_KIT_DELAY_MS = 1400;

/**
 * Offers the recovery kit after the person's first conversation: when they send a message and their account has no
 * recovery key yet (see {@link shouldOfferRecoveryKit}). It waits for a calm moment: never while a call is starting
 * or running, or while another dialog is open; it tries again on the next message instead.
 */
export class RecoveryKitPrompter {
    private static internalInstance?: RecoveryKitPrompter;

    public static get instance(): RecoveryKitPrompter {
        RecoveryKitPrompter.internalInstance ??= new RecoveryKitPrompter();
        return RecoveryKitPrompter.internalInstance;
    }

    private client?: MatrixClient;
    private dispatcherRef?: string;
    private timer?: number;
    /** The kit has been opened in this session: it is offered at most once per session. */
    private offered = false;
    private checking = false;

    /**
     * @param open - Opens the kit; the default shows it as a dialog over the app.
     * @param now - The time now, in ms since the epoch.
     */
    public constructor(
        private readonly open: (client: MatrixClient) => void = (client) => void openRecoveryKit(client),
        private readonly now: () => number = Date.now,
    ) {}

    public start(client: MatrixClient): void {
        this.stop();
        this.client = client;
        this.offered = false;
        this.dispatcherRef = defaultDispatcher.register(this.onAction);
    }

    public stop(): void {
        if (this.dispatcherRef) defaultDispatcher.unregister(this.dispatcherRef);
        this.dispatcherRef = undefined;
        window.clearTimeout(this.timer);
        this.timer = undefined;
        this.client = undefined;
    }

    private onAction = (payload: ActionPayload): void => {
        if (payload.action !== "message_sent" || this.offered || this.timer !== undefined) return;
        this.timer = window.setTimeout(() => {
            this.timer = undefined;
            void this.maybeOffer();
        }, RECOVERY_KIT_DELAY_MS);
    };

    private async maybeOffer(): Promise<void> {
        const client = this.client;
        if (!client || this.offered || this.checking || !isCalmMoment()) return;
        this.checking = true;
        try {
            if (!(await shouldOfferRecoveryKit(client, this.now()))) return;
            // The checks above wait on the server, so look again: things may have changed meanwhile.
            if (this.client !== client || this.offered || !isCalmMoment()) return;
            this.offered = true;
            this.open(client);
        } catch (e) {
            logger.warn("Could not check whether to offer the recovery kit", e);
        } finally {
            this.checking = false;
        }
    }
}

/** No other dialog is open, and no call is starting or running. */
function isCalmMoment(): boolean {
    if (Modal.hasDialogs()) return false;
    const calls = CallStore.instance;
    if (calls.connectedCalls.size > 0 || calls.joiningCalls.size > 0) return false;
    return SDKContextClass.instance.legacyCallHandler.getAllActiveCalls().length === 0;
}

async function openRecoveryKit(client: MatrixClient): Promise<void> {
    // Loaded when needed: the kit is shown at most once per session.
    const { showRecoveryKit } = await import("../components/views/desktop/RecoveryKitDialog");
    showRecoveryKit(client);
}
