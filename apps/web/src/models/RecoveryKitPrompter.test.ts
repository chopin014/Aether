/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { RECOVERY_KIT_DELAY_MS, RecoveryKitPrompter } from "./RecoveryKitPrompter";
import defaultDispatcher from "../dispatcher/dispatcher";
import Modal from "../Modal";
import { CallStore } from "../stores/CallStore";
import { SDKContextClass } from "../contexts/SDKContextClass";
import { shouldOfferRecoveryKit } from "../viewmodels/encryption/recoveryKitRecord";
import { type Call } from "../models/Call";

vi.mock("../viewmodels/encryption/recoveryKitRecord", () => ({ shouldOfferRecoveryKit: vi.fn(async () => true) }));

describe("RecoveryKitPrompter", () => {
    const client = {} as MatrixClient;
    let open: Mock<(client: MatrixClient) => void>;
    let prompter: RecoveryKitPrompter;

    /** Sends a message, then waits for the kit's moment to come. */
    async function sendMessage(): Promise<void> {
        defaultDispatcher.dispatch({ action: "message_sent" }, true);
        await vi.advanceTimersByTimeAsync(RECOVERY_KIT_DELAY_MS + 10);
    }

    beforeEach(() => {
        vi.useFakeTimers();
        open = vi.fn();
        vi.spyOn(Modal, "hasDialogs").mockReturnValue(false);
        vi.spyOn(CallStore.instance, "connectedCalls", "get").mockReturnValue(new Set());
        vi.spyOn(CallStore.instance, "joiningCalls", "get").mockReturnValue(new Set());
        vi.spyOn(SDKContextClass.instance.legacyCallHandler, "getAllActiveCalls").mockReturnValue([]);
        prompter = new RecoveryKitPrompter(open, () => 1000);
        prompter.start(client);
    });

    afterEach(() => {
        prompter.stop();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.mocked(shouldOfferRecoveryKit).mockReset().mockResolvedValue(true);
    });

    it("offers the kit a moment after the person sends a message, once a session", async () => {
        defaultDispatcher.dispatch({ action: "message_sent" }, true);
        await vi.advanceTimersByTimeAsync(RECOVERY_KIT_DELAY_MS - 100);
        expect(open).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
        expect(shouldOfferRecoveryKit).toHaveBeenCalledWith(client, 1000);
        expect(open).toHaveBeenCalledWith(client);

        await sendMessage();
        expect(open).toHaveBeenCalledTimes(1);
    });

    it("does nothing for other actions", async () => {
        defaultDispatcher.dispatch({ action: "view_room" }, true);
        await vi.advanceTimersByTimeAsync(RECOVERY_KIT_DELAY_MS * 2);
        expect(open).not.toHaveBeenCalled();
    });

    it("does not offer it when the account does not need it", async () => {
        vi.mocked(shouldOfferRecoveryKit).mockResolvedValue(false);
        await sendMessage();
        expect(open).not.toHaveBeenCalled();
    });

    it("waits for the next message while another dialog is open", async () => {
        vi.mocked(Modal.hasDialogs).mockReturnValue(true);
        await sendMessage();
        expect(open).not.toHaveBeenCalled();

        vi.mocked(Modal.hasDialogs).mockReturnValue(false);
        await sendMessage();
        expect(open).toHaveBeenCalledTimes(1);
    });

    it("never interrupts a call that is starting or running", async () => {
        vi.spyOn(CallStore.instance, "joiningCalls", "get").mockReturnValue(new Set([{} as Call]));
        await sendMessage();
        expect(open).not.toHaveBeenCalled();

        vi.spyOn(CallStore.instance, "joiningCalls", "get").mockReturnValue(new Set());
        vi.spyOn(CallStore.instance, "connectedCalls", "get").mockReturnValue(new Set([{} as Call]));
        await sendMessage();
        expect(open).not.toHaveBeenCalled();
    });

    it("stops listening when the session ends", async () => {
        prompter.stop();
        await sendMessage();
        expect(open).not.toHaveBeenCalled();
    });
});
