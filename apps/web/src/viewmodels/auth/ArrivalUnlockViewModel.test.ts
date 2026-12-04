/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient, TypedEventEmitter } from "matrix-js-sdk/src/matrix";
import { VerificationPhase, VerificationRequestEvent, VerifierEvent } from "matrix-js-sdk/src/crypto-api";

import { ArrivalUnlockViewModel } from "./ArrivalUnlockViewModel";
import { Phase, type SetupEncryptionStore } from "../../stores/SetupEncryptionStore";
import { WrongSecretStorageKeyError } from "../../SecurityManager";
import Modal from "../../Modal";

vi.mock("../../components/views/dialogs/ResetIdentityDialog", () => ({ ResetIdentityDialog: () => null }));

/** Stands in for the shared store that follows confirming this device. */
class FakeStore extends TypedEventEmitter<"update", { update: () => void }> {
    public phase = Phase.Loading;
    public hasDevicesToVerifyAgainst = true;
    public keyInfo: object | null = {};
    public verificationRequest: unknown = null;
    public start = vi.fn();
    public stop = vi.fn();
    public usePassPhrase = vi.fn(async (): Promise<void> => {});
    public lostKeys = vi.fn(() => false);

    public set(phase: Phase): void {
        this.phase = phase;
        this.emit("update");
    }

    public done = vi.fn(() => this.set(Phase.Finished));
    public skipConfirm = vi.fn(() => this.set(Phase.Finished));
}

class FakeVerifier extends TypedEventEmitter<
    VerifierEvent.ShowSas,
    { [VerifierEvent.ShowSas]: (sas: unknown) => void }
> {
    public verify = vi.fn(() => new Promise<void>(() => {}));
    public getShowSasCallbacks = vi.fn(() => null);
}

class FakeRequest extends TypedEventEmitter<
    VerificationRequestEvent.Change,
    { [VerificationRequestEvent.Change]: () => void }
> {
    public phase = VerificationPhase.Requested;
    public verifier?: FakeVerifier;
    public cancellationCode: string | null = null;
    public cancel = vi.fn(async () => this.move(VerificationPhase.Cancelled));
    public startVerification = vi.fn(async () => {
        this.verifier = new FakeVerifier();
        return this.verifier;
    });

    public move(phase: VerificationPhase): void {
        this.phase = phase;
        this.emit(VerificationRequestEvent.Change);
    }
}

function setup(): {
    vm: ArrivalUnlockViewModel;
    store: FakeStore;
    request: FakeRequest;
    onFinished: () => void;
    crypto: { requestOwnUserVerification: ReturnType<typeof vi.fn>; getCrossSigningKeyId: ReturnType<typeof vi.fn> };
} {
    const store = new FakeStore();
    const request = new FakeRequest();
    const crypto = {
        requestOwnUserVerification: vi.fn(async () => request),
        getCrossSigningKeyId: vi.fn(async () => null),
    };
    const client = Object.assign(new TypedEventEmitter<string, Record<string, () => void>>(), {
        getCrypto: () => crypto,
    }) as unknown as MatrixClient;
    const onFinished = vi.fn();
    const vm = new ArrivalUnlockViewModel({
        client,
        onFinished,
        store: store as unknown as SetupEncryptionStore,
    });
    return { vm, store, request, onFinished, crypto };
}

describe("ArrivalUnlockViewModel", () => {
    beforeEach(() => {
        vi.spyOn(Modal, "createDialog").mockReturnValue({ finished: new Promise(() => {}), close: vi.fn() });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("loads, then offers the ways this account can confirm", () => {
        const { vm, store } = setup();
        expect(store.start).toHaveBeenCalled();
        // Apps force confirming new devices unless their config says otherwise.
        expect(vm.getSnapshot()).toMatchObject({ step: "loading", canSkip: false });

        store.hasDevicesToVerifyAgainst = false;
        store.set(Phase.Intro);
        expect(vm.getSnapshot()).toMatchObject({ step: "choose", canUseDevice: false, canUseKey: true });

        vm.dispose();
        expect(store.stop).toHaveBeenCalled();
    });

    it("unlocks with the recovery key", async () => {
        const { vm, store, onFinished } = setup();
        store.set(Phase.Intro);
        vm.useKey();
        expect(vm.getSnapshot().step).toBe("key");

        store.usePassPhrase.mockImplementation(async () => store.set(Phase.Done));
        await vm.submitKey("EsTc abcd");
        expect(store.usePassPhrase).toHaveBeenCalledWith("EsTc abcd");
        expect(vm.getSnapshot()).toMatchObject({ step: "unlocked", checkingKey: false });

        vm.finish();
        expect(store.done).toHaveBeenCalled();
        expect(onFinished).toHaveBeenCalledTimes(1);
    });

    it("says when the recovery key is wrong, or unlocking fails", async () => {
        const { vm, store } = setup();
        store.set(Phase.Intro);
        vm.useKey();

        store.usePassPhrase.mockRejectedValueOnce(new WrongSecretStorageKeyError());
        await vm.submitKey("nope");
        expect(vm.getSnapshot()).toMatchObject({ step: "key", checkingKey: false, keyError: "wrong" });

        store.usePassPhrase.mockRejectedValueOnce(new Error("network"));
        await vm.submitKey("EsTc abcd");
        expect(vm.getSnapshot().keyError).toBe("failed");

        // Unlocking that ends without the account's keys trusted is a failure too.
        store.usePassPhrase.mockResolvedValueOnce(undefined);
        await vm.submitKey("EsTc abcd");
        expect(vm.getSnapshot().keyError).toBe("failed");

        vm.back();
        expect(vm.getSnapshot()).toMatchObject({ step: "choose", keyError: undefined });
    });

    it("confirms with another device by comparing emoji", async () => {
        const { vm, store, request } = setup();
        store.set(Phase.Intro);
        await vm.useDevice();
        expect(vm.getSnapshot().step).toBe("device");

        request.move(VerificationPhase.Ready);
        expect(request.startVerification).toHaveBeenCalledWith("m.sas.v1");
        await Promise.resolve();
        await Promise.resolve();
        const verifier = request.verifier!;
        expect(verifier.verify).toHaveBeenCalled();

        const sas = {
            sas: {
                emoji: [
                    ["🐶", "dog"],
                    ["🔑", "key"],
                ],
            },
            confirm: vi.fn(async () => {}),
            mismatch: vi.fn(),
        };
        verifier.emit(VerifierEvent.ShowSas, sas);
        expect(vm.getSnapshot()).toMatchObject({ step: "compare", emoji: ["🐶", "🔑"] });

        vm.confirmEmoji();
        expect(sas.confirm).toHaveBeenCalled();
        expect(vm.getSnapshot().step).toBe("unlocking");

        request.move(VerificationPhase.Done);
        store.set(Phase.Done);
        expect(vm.getSnapshot().step).toBe("unlocked");
    });

    it("keeps looking for the account's keys after the devices agree", async () => {
        vi.useFakeTimers();
        try {
            const { vm, store, request, crypto } = setup();
            store.set(Phase.Intro);
            await vm.useDevice();
            request.move(VerificationPhase.Ready);
            await Promise.resolve();
            await Promise.resolve();
            vm.confirmEmoji();
            request.move(VerificationPhase.Done);
            await vi.advanceTimersByTimeAsync(2000);
            // The devices agreed, but the account's keys haven't come yet.
            expect(vm.getSnapshot().step).toBe("unlocking");

            crypto.getCrossSigningKeyId.mockResolvedValue("master");
            await vi.advanceTimersByTimeAsync(1000);
            expect(vm.getSnapshot().step).toBe("unlocked");
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it("stops when the emoji don't match", async () => {
        const { vm, store, request } = setup();
        store.set(Phase.Intro);
        await vm.useDevice();
        request.move(VerificationPhase.Started);
        request.verifier = new FakeVerifier();
        request.move(VerificationPhase.Started);
        const sas = { sas: { emoji: [["🐶", "dog"]] }, confirm: vi.fn(), mismatch: vi.fn() };
        request.verifier.emit(VerifierEvent.ShowSas, sas);

        vm.rejectEmoji();
        expect(sas.mismatch).toHaveBeenCalled();
        expect(vm.getSnapshot()).toMatchObject({ step: "choose", deviceProblem: "mismatch", emoji: [] });
    });

    it("goes back to the choice when the other device cancels", async () => {
        const { vm, store, request } = setup();
        store.set(Phase.Intro);
        await vm.useDevice();
        request.move(VerificationPhase.Cancelled);
        expect(vm.getSnapshot()).toMatchObject({ step: "choose", deviceProblem: "cancelled" });
    });

    it("cancels its request when the person goes back", async () => {
        const { vm, store, request } = setup();
        store.set(Phase.Intro);
        await vm.useDevice();
        vm.back();
        expect(request.cancel).toHaveBeenCalled();
        expect(vm.getSnapshot().step).toBe("choose");
    });

    it("follows a request started on the other device", () => {
        const { vm, store } = setup();
        const incoming = new FakeRequest();
        store.verificationRequest = incoming;
        store.set(Phase.Intro);
        expect(vm.getSnapshot().step).toBe("device");
        incoming.move(VerificationPhase.Ready);
        expect(incoming.startVerification).toHaveBeenCalled();
    });

    it("can be put off, after making sure", () => {
        const { vm, store, onFinished } = setup();
        store.set(Phase.Intro);
        vm.skip();
        expect(vm.getSnapshot().step).toBe("confirm_skip");
        vm.back();
        expect(vm.getSnapshot().step).toBe("choose");
        vm.skip();
        vm.confirmSkip();
        expect(store.skipConfirm).toHaveBeenCalled();
        expect(onFinished).toHaveBeenCalledTimes(1);
    });

    it("offers to start again with new keys", () => {
        const { vm } = setup();
        vm.cantConfirm();
        expect(Modal.createDialog).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ variant: "confirm" }),
        );
    });
});
