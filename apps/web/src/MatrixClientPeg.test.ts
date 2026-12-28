/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach, type Mock } from "vitest";
import { logger } from "matrix-js-sdk/src/logger";
import { type CryptoApi } from "matrix-js-sdk/src/crypto-api";
import {
    ClientEvent,
    type IPushRules,
    type IStartClientOpts,
    type MatrixClient,
    MatrixError,
    SyncState,
} from "matrix-js-sdk/src/matrix";
import fetchMock from "@fetch-mock/vitest";
import { advanceDateAndTime, stubClient, createTestClient } from "test-utils";

import { type IMatrixClientPeg, MatrixClientPeg as peg } from "./MatrixClientPeg";
import { presencePreferenceKey } from "./utils/presencePreference";
import SdkConfig from "./SdkConfig";
import PlatformPeg from "./PlatformPeg";
import type BasePlatform from "./BasePlatform";
import { createClientWithCreds } from "./utils/createMatrixClient";
import { ACCESS_TOKEN_EXPIRY_STORAGE_KEY, AccessTokenRenewal } from "./utils/tokens/AccessTokenRenewal";
import * as StorageManager from "./utils/StorageManager";
import { type ResumeAdoption, SlidingSyncManager } from "./SlidingSyncManager";
import { ResumeSession } from "./sliding-sync/ResumeSession";
import { MissingSavedRoomsError } from "./sliding-sync/MissingSavedRoomsError";
import { type ResumeContext } from "./sliding-sync/ResumeCheckpoint";
import { LegacyCryptoStoreError } from "./utils/LegacyCryptoStoreError.ts";
import SettingsStore from "./settings/SettingsStore";
import Modal from "./Modal";
// These internal startup gates verify the SDK patch; neither class is exported by matrix.ts.
// oxlint-disable-next-line no-restricted-imports
import { SyncApi } from "matrix-js-sdk/src/sync";
// oxlint-disable-next-line no-restricted-imports
import { SlidingSyncSdk } from "matrix-js-sdk/src/sliding-sync-sdk";
import {
    ExtensionState,
    SlidingSync,
    SlidingSyncEvent,
    SlidingSyncState,
    type MSC3575SlidingSyncResponse,
} from "matrix-js-sdk/src/sliding-sync";

vi.useFakeTimers();

const PegClass = Object.getPrototypeOf(peg).constructor;

describe("MatrixClientPeg", () => {
    beforeEach(() => {
        // stub out Logger.log which gets called a lot and clutters up the test output
        vi.spyOn(logger, "log").mockImplementation(() => {});
    });

    afterEach(() => {
        localStorage.clear();
        window.location.hash = "";
        vi.restoreAllMocks();

        // some of the tests assign `MatrixClientPeg.matrixClient`: clear it, to prevent leakage between tests
        peg.unset();
    });

    it("setJustRegisteredUserId", () => {
        stubClient();
        (peg as any).matrixClient = peg.get();
        peg.setJustRegisteredUserId("@userId:matrix.org");
        expect(peg.safeGet().credentials.userId).toBe("@userId:matrix.org");
        expect(peg.currentUserIsJustRegistered()).toBe(true);
        expect(peg.userRegisteredWithinLastHours(0)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(1)).toBe(true);
        expect(peg.userRegisteredWithinLastHours(24)).toBe(true);
        advanceDateAndTime(1 * 60 * 60 * 1000 + 1);
        expect(peg.userRegisteredWithinLastHours(0)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(1)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(24)).toBe(true);
        advanceDateAndTime(24 * 60 * 60 * 1000);
        expect(peg.userRegisteredWithinLastHours(0)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(1)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(24)).toBe(false);
    });

    it("setJustRegisteredUserId(null)", () => {
        stubClient();
        (peg as any).matrixClient = peg.get();
        peg.setJustRegisteredUserId(null);
        expect(peg.currentUserIsJustRegistered()).toBe(false);
        expect(peg.userRegisteredWithinLastHours(0)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(1)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(24)).toBe(false);
        advanceDateAndTime(1 * 60 * 60 * 1000 + 1);
        expect(peg.userRegisteredWithinLastHours(0)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(1)).toBe(false);
        expect(peg.userRegisteredWithinLastHours(24)).toBe(false);
    });

    describe(".start", () => {
        let testPeg: IMatrixClientPeg;

        beforeEach(() => {
            // instantiate a MatrixClientPegClass instance, with a new MatrixClient
            testPeg = new PegClass();
            fetchMock.get("http://example.com/_matrix/client/versions", {});

            const mockClient = createTestClient();
            mockClient.initRustCrypto = vi.fn();
            mockClient.startClient = vi.fn();
            mockClient.setSyncPresence = vi.fn().mockResolvedValue(undefined);
            // The server offers sliding sync, which tests turning it on rely on.
            mockClient.doesServerSupportUnstableFeature = vi.fn().mockResolvedValue(true);
            testPeg.set(mockClient as unknown as MatrixClient);
        });

        it("should apply saved invisible intent immediately after starting the SDK", async () => {
            const client = testPeg.safeGet();
            localStorage.setItem(presencePreferenceKey(client), "offline");
            await testPeg.start();
            expect(client.setSyncPresence).toHaveBeenCalledWith("offline");
            expect(vi.mocked(client.startClient).mock.invocationCallOrder[0]).toBeLessThan(
                vi.mocked(client.setSyncPresence).mock.invocationCallOrder[0],
            );
        });

        it.each([
            ["#/room/!target:example.org", "!target:example.org"],
            ["#/room/%21target%3Aexample.org/%24event?via=example.org", "!target:example.org"],
            ["", "!last:example.org"],
            ["#/", "!last:example.org"],
            ["#/home", undefined],
            ["#/room/%23alias%3Aexample.org", undefined],
        ])("prioritizes the startup destination for sliding sync at %s", async (route, expectedRoomId) => {
            window.location.hash = route;
            localStorage.setItem("mx_last_room_id", "!last:example.org");
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            vi.spyOn(SettingsStore, "getValue").mockImplementation((name, ...args) => {
                if (name === "feature_simplified_sliding_sync") return true;
                return getValue(name, ...args);
            });
            const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
            await testPeg.start();
            expect(setup).toHaveBeenCalledWith(
                testPeg.safeGet(),
                expectedRoomId,
                route === "#/home" ? { roomId: "!last:example.org", spaceId: undefined } : undefined,
                undefined,
            );
        });

        it.each([
            [
                "!space:example.org",
                "!channel:example.org",
                { roomId: "!channel:example.org", spaceId: "!space:example.org" },
            ],
            ["home", "!channel:example.org", { roomId: "!last:example.org", spaceId: undefined }],
            ["!space:example.org", "#alias:example.org", { roomId: undefined, spaceId: "!space:example.org" }],
        ])("prefetches the saved Home context without selecting it (%s, %s)", async (space, channel, expected) => {
            window.location.hash = "#/home";
            localStorage.setItem("mx_active_space", space);
            localStorage.setItem(`mx_space_context_${space}`, channel);
            localStorage.setItem("mx_last_room_id", "!last:example.org");
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            vi.spyOn(SettingsStore, "getValue").mockImplementation((name, ...args) => {
                if (name === "feature_simplified_sliding_sync") return true;
                return getValue(name, ...args);
            });
            const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
            await testPeg.start();
            expect(setup).toHaveBeenCalledWith(testPeg.safeGet(), undefined, expected, undefined);
            expect(window.location.hash).toBe("#/home");
        });

        describe("with sliding sync turned on", () => {
            beforeEach(() => {
                const getValue = SettingsStore.getValue.bind(SettingsStore);
                vi.spyOn(SettingsStore, "getValue").mockImplementation((name, ...args) => {
                    if (name === "feature_simplified_sliding_sync") return true;
                    return getValue(name, ...args);
                });
            });

            it("uses regular sync where the server offers no sliding sync", async () => {
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(false);
                const setup = vi.spyOn(SlidingSyncManager.instance, "setup");
                const discard = vi.spyOn(SlidingSyncManager.instance, "discardPrefetchedSnapshot");
                const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);
                await testPeg.start();
                expect(setup).not.toHaveBeenCalled();
                expect(startClient.mock.calls[0][0]?.slidingSync).toBeUndefined();
                // The saved rooms read while the stores opened are let go.
                expect(discard).toHaveBeenCalled();
            });

            it("decides at once from the answer kept from last time, and reloads if the server has since dropped it", async () => {
                // This device has rooms saved from sliding sync to show.
                vi.spyOn(SlidingSyncManager.instance, "hasPrefetchedSnapshot").mockResolvedValue(true);
                // The answer kept from last time, then the new one once the server has answered.
                vi.spyOn(SlidingSyncManager.instance, "knownServerSupport")
                    .mockReturnValueOnce(true)
                    .mockReturnValue(false);
                const answer = Promise.withResolvers<boolean | undefined>();
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockReturnValue(answer.promise);
                const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                vi.spyOn(SlidingSyncManager.instance, "isActiveFor").mockReturnValue(true);
                const reload = vi.fn();
                vi.spyOn(PlatformPeg, "get").mockReturnValue({ reload } as unknown as BasePlatform);
                // Starting does not wait for the server's answer.
                await testPeg.start();
                expect(setup).toHaveBeenCalledOnce();
                const fenced = Promise.withResolvers<void>();
                const invalidate = vi.spyOn(ResumeSession.instance, "invalidate").mockReturnValue(fenced.promise);
                answer.resolve(false);
                // No saved position outlives the move to regular sync: the reload waits for the fence.
                await vi.waitFor(() => expect(invalidate).toHaveBeenCalled());
                expect(invalidate.mock.calls[0].slice(0, 2)).toEqual([
                    testPeg.safeGet().getUserId(),
                    testPeg.safeGet().getDeviceId(),
                ]);
                for (let i = 0; i < 10; i++) await Promise.resolve();
                expect(reload).not.toHaveBeenCalled();
                fenced.resolve();
                await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
            });

            it("stops syncing and says so, rather than reload, when the saved position cannot be fenced", async () => {
                vi.spyOn(SlidingSyncManager.instance, "hasPrefetchedSnapshot").mockResolvedValue(true);
                vi.spyOn(SlidingSyncManager.instance, "knownServerSupport")
                    .mockReturnValueOnce(true)
                    .mockReturnValue(false);
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(false);
                vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                vi.spyOn(SlidingSyncManager.instance, "isActiveFor").mockReturnValue(true);
                const shutdown = vi.spyOn(SlidingSyncManager.instance, "shutdown").mockResolvedValue(undefined);
                const createDialog = vi.spyOn(Modal, "createDialog").mockReturnValue(undefined as never);
                const reload = vi.fn();
                vi.spyOn(PlatformPeg, "get").mockReturnValue({ reload } as unknown as BasePlatform);
                vi.spyOn(ResumeSession.instance, "invalidate").mockRejectedValue(new Error("blocked"));
                testPeg.safeGet().stopClient = vi.fn();
                await testPeg.start();
                await vi.waitFor(() => expect(createDialog).toHaveBeenCalledOnce());
                for (let i = 0; i < 10; i++) await Promise.resolve();
                // The position stays trusted: a reload would sync past it.
                expect(reload).not.toHaveBeenCalled();
                expect(shutdown).toHaveBeenCalled();
                expect(testPeg.safeGet().stopClient).toHaveBeenCalled();
            });

            it("does not reload when the server's new answer could not be kept, which would reload every time", async () => {
                vi.spyOn(SlidingSyncManager.instance, "hasPrefetchedSnapshot").mockResolvedValue(true);
                // The old answer still reads back, as when storage is full.
                vi.spyOn(SlidingSyncManager.instance, "knownServerSupport").mockReturnValue(true);
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(false);
                vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                vi.spyOn(SlidingSyncManager.instance, "isActiveFor").mockReturnValue(true);
                const reload = vi.fn();
                vi.spyOn(PlatformPeg, "get").mockReturnValue({ reload } as unknown as BasePlatform);
                await testPeg.start();
                for (let i = 0; i < 5; i++) await Promise.resolve();
                expect(reload).not.toHaveBeenCalled();
            });

            it("waits for the server, though it offered sliding sync before, where no rooms are saved from it", async () => {
                // Such as the first start after the switch to sliding sync, then offline: regular sync shows what it
                // saved, where sliding sync would show nothing.
                vi.spyOn(SlidingSyncManager.instance, "knownServerSupport").mockReturnValue(true);
                vi.spyOn(SlidingSyncManager.instance, "hasPrefetchedSnapshot").mockResolvedValue(false);
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(undefined);
                const setup = vi.spyOn(SlidingSyncManager.instance, "setup");
                await testPeg.start();
                expect(setup).not.toHaveBeenCalled();
            });

            it("uses regular sync for a while where sliding sync failed lately, though offered", async () => {
                vi.spyOn(SlidingSyncManager.instance, "isUnusable").mockReturnValue(true);
                const asked = vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync");
                const setup = vi.spyOn(SlidingSyncManager.instance, "setup");
                await testPeg.start();
                expect(setup).not.toHaveBeenCalled();
                expect(asked).not.toHaveBeenCalled();
            });

            it.each([
                ["reloads to regular sync", true],
                ["does not reload, which would happen every time, when that could not be kept", false],
            ])("%s when sliding sync fails on the server though offered", async (_, kept) => {
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                vi.spyOn(SlidingSyncManager.instance, "isActiveFor").mockReturnValue(true);
                const isUnusable = vi.spyOn(SlidingSyncManager.instance, "isUnusable").mockReturnValue(false);
                let fails: () => void = () => {};
                vi.spyOn(SlidingSyncManager.instance, "onUnusable").mockImplementation((listener) => {
                    fails = listener;
                    return () => {};
                });
                const reload = vi.fn();
                vi.spyOn(PlatformPeg, "get").mockReturnValue({ reload } as unknown as BasePlatform);
                await testPeg.start();
                expect(reload).not.toHaveBeenCalled();
                const order: string[] = [];
                vi.spyOn(ResumeSession.instance, "invalidate").mockImplementation(async () => void order.push("fence"));
                reload.mockImplementation(() => order.push("reload"));

                isUnusable.mockReturnValue(kept);
                fails();

                if (kept) await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
                for (let i = 0; i < 10; i++) await Promise.resolve();
                expect(reload).toHaveBeenCalledTimes(kept ? 1 : 0);
                // The saved position is fenced before the reload to regular sync.
                expect(order).toEqual(kept ? ["fence", "reload"] : []);
            });

            it("moves to regular sync only once a call has ended, as reloading would hang up on it", async () => {
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                vi.spyOn(SlidingSyncManager.instance, "isActiveFor").mockReturnValue(true);
                const isUnusable = vi.spyOn(SlidingSyncManager.instance, "isUnusable").mockReturnValue(false);
                let fails: () => void = () => {};
                vi.spyOn(SlidingSyncManager.instance, "onUnusable").mockImplementation((listener) => {
                    fails = listener;
                    return () => {};
                });
                const reload = vi.fn();
                vi.spyOn(PlatformPeg, "get").mockReturnValue({ reload } as unknown as BasePlatform);
                const { CallStore, CallStoreEvent } = await import("./stores/CallStore");
                const connected = new Set([{} as never]);
                vi.spyOn(CallStore.instance, "connectedCalls", "get").mockImplementation(() => connected);
                await testPeg.start();

                isUnusable.mockReturnValue(true);
                fails();
                // The call stores are loaded when it fails.
                await vi.dynamicImportSettled();
                for (let i = 0; i < 10; i++) await Promise.resolve();

                expect(reload).not.toHaveBeenCalled();

                connected.clear();
                CallStore.instance.emit(CallStoreEvent.ConnectedCalls, connected);
                await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
            });

            describe("deciding whether to resume", () => {
                afterEach(() => {
                    ResumeSession.resetForTests();
                    localStorage.clear();
                });

                it("fences saved resume state before a start that moves to regular sync", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(false);
                    const order: string[] = [];
                    const plan = vi.spyOn(ResumeSession.instance, "plan").mockImplementation(async () => {
                        order.push("plan");
                        return { kind: "regular" };
                    });
                    vi.spyOn(SlidingSyncManager.instance, "discardPrefetchedSnapshot").mockImplementation(
                        () => void order.push("discard"),
                    );
                    vi.spyOn(testPeg.safeGet(), "startClient").mockImplementation(async () => void order.push("sync"));
                    await testPeg.start();
                    expect(plan).toHaveBeenCalledOnce();
                    expect(plan.mock.calls[0][1]).toBe(false);
                    // The open cache is fenced in place, before it is let go and before any request.
                    expect(order).toEqual(["plan", "discard", "sync"]);
                });

                it("asks with what the start knows, and does not resume without ownership of the saved state", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    const plan = vi.spyOn(ResumeSession.instance, "plan");
                    await testPeg.start();
                    const [input, slidingSync] = plan.mock.calls[0];
                    expect(slidingSync).toBe(true);
                    expect(input).toEqual(
                        expect.objectContaining({
                            enabled: true,
                            userId: testPeg.safeGet().getUserId(),
                            deviceId: testPeg.safeGet().getDeviceId(),
                            serverOffersSlidingSync: true,
                            unusable: false,
                            persistentCrypto: true,
                        }),
                    );
                    await expect(plan.mock.results[0].value).resolves.toEqual({ kind: "ordinary" });
                });

                it("does not call crypto persistent where it did not start on this client", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    const plan = vi.spyOn(ResumeSession.instance, "plan");
                    // Crypto started for this client once; the next client of the same peg starts without it.
                    await testPeg.start();
                    expect(plan.mock.calls[0][0].persistentCrypto).toBe(true);
                    const next = createTestClient();
                    next.startClient = vi.fn();
                    next.doesServerSupportUnstableFeature = vi.fn().mockResolvedValue(true);
                    testPeg.set(next as unknown as MatrixClient);
                    const previous = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
                    vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                        name === "lowBandwidth" ? true : previous(name, ...args),
                    );
                    await testPeg.start();
                    expect(plan.mock.calls[1][0]).toMatchObject({ persistentCrypto: false, lowBandwidth: true });
                });

                it("does not call crypto persistent once a later start of it failed", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    const plan = vi.spyOn(ResumeSession.instance, "plan");
                    await testPeg.start();
                    // Such as a rehydration that restarts crypto: the plan of any start after it must not trust it.
                    vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockRejectedValue(new Error("no store"));
                    await expect(testPeg.start()).rejects.toThrow("no store");
                    expect(plan).toHaveBeenCalledTimes(1);
                    expect(
                        (testPeg as unknown as { persistentCryptoClient?: MatrixClient }).persistentCryptoClient,
                    ).toBeUndefined();
                });

                it("adopts the saved rows for a resume and sets the manager up with them", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    const context = { conn_id: "aether-resume-v1" } as ResumeContext;
                    vi.spyOn(ResumeSession.instance, "plan").mockResolvedValue({ kind: "resume", context });
                    const adoption = { generation: 1 } as ResumeAdoption;
                    const adopt = vi.spyOn(SlidingSyncManager.instance, "adoptForResume").mockResolvedValue(adoption);
                    const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    await testPeg.start();
                    expect(adopt).toHaveBeenCalledWith(testPeg.safeGet(), context);
                    expect(setup.mock.calls[0][3]).toBe(adoption);
                });

                it("keeps ownership until crypto has opened, and starts nothing more once the session is taken over", async () => {
                    // This window owns resume.
                    vi.stubGlobal("navigator", {
                        ...navigator,
                        locks: {
                            request: (_name: string, _options: unknown, callback: () => Promise<void>) => callback(),
                        },
                    });
                    try {
                        const resume = ResumeSession.resetForTests();
                        await resume.acquire(() => true);
                        vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                        const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                        const crypto = Promise.withResolvers<void>();
                        vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockReturnValue(crypto.promise);
                        const starting = testPeg.start();
                        await vi.waitFor(() => expect(testPeg.safeGet().initRustCrypto).toHaveBeenCalled());

                        // Another window takes the session over while crypto is still opening.
                        const releasing = resume.release();
                        for (let i = 0; i < 10; i++) await Promise.resolve();
                        // It must not open the same crypto store yet.
                        expect(resume.isOwner).toBe(true);

                        crypto.resolve();
                        await expect(starting).rejects.toThrow("stopped while it was being started");
                        await releasing;
                        expect(resume.isOwner).toBe(false);
                        expect(setup).not.toHaveBeenCalled();
                        expect(testPeg.safeGet().startClient).not.toHaveBeenCalled();
                        expect(
                            (testPeg as unknown as { persistentCryptoClient?: MatrixClient }).persistentCryptoClient,
                        ).toBeUndefined();
                    } finally {
                        vi.unstubAllGlobals();
                    }
                });

                it("starts the client from where the manager says the connection resumes", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    const resume = { pos: "saved", connId: "aether-resume-v1", shape: "s", checkpoint: vi.fn() };
                    const resumeFor = vi.spyOn(SlidingSyncManager.instance, "resumeFor").mockReturnValue(resume);
                    const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);
                    await testPeg.start();
                    expect(resumeFor).toHaveBeenCalledWith(testPeg.safeGet());
                    expect(startClient.mock.calls[0][0]?.slidingSyncResume).toBe(resume);
                });

                describe("when a resumed connection ends by itself", () => {
                    let reload: ReturnType<typeof vi.fn>;
                    let order: string[];

                    beforeEach(() => {
                        vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                        vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                        vi.spyOn(SlidingSyncManager.instance, "isActiveFor").mockReturnValue(true);
                        vi.spyOn(SlidingSyncManager.instance, "resumeFor").mockReturnValue({
                            pos: "saved",
                            connId: "aether-resume-v1",
                            shape: "s",
                            checkpoint: vi.fn(),
                        });
                        order = [];
                        vi.spyOn(ResumeSession.instance, "invalidate").mockImplementation(
                            async () => void order.push("fence"),
                        );
                        reload = vi.fn(() => order.push("reload"));
                        vi.spyOn(PlatformPeg, "get").mockReturnValue({ reload } as unknown as BasePlatform);
                    });

                    afterEach(() => sessionStorage.clear());

                    /** Start the client, and return how its sliding sync loop is told to end. */
                    async function start(): Promise<NonNullable<IStartClientOpts["onSlidingSyncLoopEnded"]>> {
                        const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);
                        await testPeg.start();
                        const ended = startClient.mock.calls.at(-1)![0]?.onSlidingSyncLoopEnded;
                        expect(ended).toBeDefined();
                        return ended!;
                    }

                    async function settle(): Promise<void> {
                        await vi.dynamicImportSettled();
                        for (let i = 0; i < 20; i++) await Promise.resolve();
                    }

                    it("leaves a loop the client stopped itself alone", async () => {
                        (await start())({ stopped: true });
                        await settle();
                        expect(order).toEqual([]);
                    });

                    it("fences a rejected position and reloads into a fresh start, which saves a new one the first time only", async () => {
                        const client = testPeg.safeGet();
                        const bypassed = (): boolean =>
                            ResumeSession.instance.consumeFreshStartBypass(client.getUserId()!, client.getDeviceId()!);
                        (await start())({ stopped: false, rejected: new Error("M_UNKNOWN_POS") });
                        await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
                        expect(order).toEqual(["fence", "reload"]);
                        expect(bypassed()).toBe(false);

                        // A server that refuses the new connection as well must not make the app reload for ever.
                        (await start())({ stopped: false, rejected: new Error("M_UNKNOWN_POS") });
                        await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
                        expect(order).toEqual(["fence", "reload", "fence", "reload"]);
                        expect(bypassed()).toBe(true);
                    });

                    it("fences a saved base missing joined rooms and reloads into a fresh start, as for a rejection", async () => {
                        const client = testPeg.safeGet();
                        // This browser session's recovery from other failures is spent already.
                        ResumeSession.instance.takeRecoveryRetry(client.getUserId()!, client.getDeviceId()!);
                        const syncState = vi.fn();
                        client.on(ClientEvent.Sync, syncState);
                        (await start())({
                            stopped: false,
                            error: new MissingSavedRoomsError(["!missing:example.org"]),
                        });
                        await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
                        expect(order).toEqual(["fence", "reload"]);
                        expect(syncState).not.toHaveBeenCalledWith(
                            SyncState.Error,
                            expect.anything(),
                            expect.anything(),
                        );
                        expect(
                            ResumeSession.instance.consumeFreshStartBypass(client.getUserId()!, client.getDeviceId()!),
                        ).toBe(false);
                    });

                    it("reloads after a failure once per session, then shows the sync error", async () => {
                        const failure = new Error("could not apply");
                        (await start())({ stopped: false, error: failure });
                        await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
                        expect(order).toEqual(["fence", "reload"]);

                        // The start after that reload fails as well.
                        const syncState = vi.fn();
                        testPeg.safeGet().on(ClientEvent.Sync, syncState);
                        (await start())({ stopped: false, error: failure });
                        await vi.waitFor(() =>
                            expect(syncState).toHaveBeenCalledWith(SyncState.Error, expect.anything(), {
                                error: failure,
                            }),
                        );
                        await settle();
                        expect(order).toEqual(["fence", "reload", "fence"]);
                    });

                    it("reloads only once a call has ended, as reloading would hang up on it", async () => {
                        const { CallStore, CallStoreEvent } = await import("./stores/CallStore");
                        const connected = new Set([{} as never]);
                        vi.spyOn(CallStore.instance, "connectedCalls", "get").mockImplementation(() => connected);
                        (await start())({ stopped: false, rejected: new Error("M_UNKNOWN_POS") });
                        await settle();
                        // Fenced at once; only the reload waits.
                        expect(order).toEqual(["fence"]);

                        connected.clear();
                        CallStore.instance.emit(CallStoreEvent.ConnectedCalls, connected);
                        await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
                    });
                });

                it.each([
                    [false, false],
                    [true, true],
                ])("plans a resume only with resuming turned on (%s)", async (on, enabled) => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    const getValue = vi.mocked(SettingsStore.getValue).getMockImplementation()!;
                    vi.mocked(SettingsStore.getValue).mockImplementation((name, ...args) =>
                        name === "feature_sliding_sync_resume" ? on : getValue(name, ...args),
                    );
                    const plan = vi.spyOn(ResumeSession.instance, "plan").mockResolvedValue({ kind: "ordinary" });
                    await testPeg.start();
                    expect(plan.mock.calls[0][0].enabled).toBe(enabled);
                });

                it("gives the client the manager's repair for restored timelines' lost history", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    const repair = { canRepair: () => false, repair: async () => {} };
                    const historyRepairFor = vi
                        .spyOn(SlidingSyncManager.instance, "historyRepairFor")
                        .mockReturnValue(repair as never);
                    const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);
                    await testPeg.start();
                    expect(historyRepairFor).toHaveBeenCalledWith(testPeg.safeGet());
                    expect(startClient.mock.calls[0][0]?.timelineHistoryRepair).toBe(repair);
                });

                it("does not watch an ordinary connection's loop for recovery", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    vi.spyOn(SlidingSyncManager.instance, "resumeFor").mockReturnValue(undefined);
                    const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);
                    await testPeg.start();
                    expect(startClient.mock.calls[0][0]?.onSlidingSyncLoopEnded).toBeUndefined();
                });

                it("sets the manager up without an adoption for an ordinary start", async () => {
                    vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                    vi.spyOn(ResumeSession.instance, "plan").mockResolvedValue({ kind: "ordinary" });
                    const adopt = vi.spyOn(SlidingSyncManager.instance, "adoptForResume");
                    const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                    await testPeg.start();
                    expect(adopt).not.toHaveBeenCalled();
                    expect(setup.mock.calls[0][3]).toBeUndefined();
                });
            });

            it("uses sliding sync where the server offers it", async () => {
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(true);
                const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                await testPeg.start();
                expect(setup).toHaveBeenCalledOnce();
                expect(setup.mock.calls[0][0]).toBe(testPeg.safeGet());
            });

            it("uses sliding sync where the server cannot be asked, if this device has rooms saved from it", async () => {
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(undefined);
                vi.spyOn(SlidingSyncManager.instance, "hasPrefetchedSnapshot").mockResolvedValue(true);
                const setup = vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
                await testPeg.start();
                expect(setup).toHaveBeenCalledOnce();
            });

            it("uses regular sync where the server cannot be asked and nothing was saved from sliding sync", async () => {
                // Such as a first start while offline: a server without sliding sync must not leave the app unsynced.
                vi.spyOn(SlidingSyncManager.instance, "serverOffersSlidingSync").mockResolvedValue(undefined);
                vi.spyOn(SlidingSyncManager.instance, "hasPrefetchedSnapshot").mockResolvedValue(false);
                const setup = vi.spyOn(SlidingSyncManager.instance, "setup");
                const discard = vi.spyOn(SlidingSyncManager.instance, "discardPrefetchedSnapshot");
                const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);
                await testPeg.start();
                expect(setup).not.toHaveBeenCalled();
                expect(startClient.mock.calls[0][0]?.slidingSync).toBeUndefined();
                expect(discard).toHaveBeenCalled();
            });
        });

        it("passes the rooms saved by the last sliding sync session to the client", async () => {
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            vi.spyOn(SettingsStore, "getValue").mockImplementation((name, ...args) => {
                if (name === "feature_simplified_sliding_sync") return true;
                return getValue(name, ...args);
            });
            vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);
            const loader = vi.fn(async () => null);
            const snapshotLoader = vi.spyOn(SlidingSyncManager.instance, "snapshotLoader").mockReturnValue(loader);
            const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);
            // The saved rooms are read while the store and crypto open.
            const prefetch = vi.spyOn(SlidingSyncManager.instance, "prefetchSnapshot").mockReturnValue(undefined);
            const initCrypto = vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);
            await testPeg.start();
            expect(prefetch).toHaveBeenCalledWith(testPeg.safeGet());
            expect(prefetch.mock.invocationCallOrder[0]).toBeLessThan(initCrypto.mock.invocationCallOrder[0]);
            expect(snapshotLoader).toHaveBeenCalledWith(testPeg.safeGet());
            expect(startClient).toHaveBeenCalledWith(
                expect.objectContaining({
                    slidingSyncSnapshot: loader,
                    // What depends on every room works the saved rooms out once for each batch the SDK applies.
                    slidingSyncSavedRoomsBatch: SlidingSyncManager.instance.holdForSavedRooms,
                }),
            );
        });

        it("should initialise the rust crypto library by default", async () => {
            const mockInitRustCrypto = vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);

            const cryptoStoreKey = new Uint8Array([1, 2, 3, 4]);
            await testPeg.start({ rustCryptoStoreKey: cryptoStoreKey });
            expect(mockInitRustCrypto).toHaveBeenCalledWith({ useIndexedDB: true, storageKey: cryptoStoreKey });
        });

        it("should try to start dehydration if dehydration is enabled", async () => {
            const mockInitRustCrypto = vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);
            const mockStartDehydration = vi.fn();
            vi.spyOn(testPeg.safeGet(), "getCrypto").mockReturnValue({
                isDehydrationSupported: vi.fn().mockResolvedValue(true),
                startDehydration: mockStartDehydration,
                setDeviceIsolationMode: vi.fn(),
            } as any);
            vi.spyOn(testPeg.safeGet(), "waitForClientWellKnown").mockResolvedValue({
                "m.homeserver": {
                    base_url: "http://example.com",
                },
                "org.matrix.msc3814": true,
            } as any);

            const cryptoStoreKey = new Uint8Array([1, 2, 3, 4]);
            await testPeg.start({ rustCryptoStoreKey: cryptoStoreKey });
            expect(mockInitRustCrypto).toHaveBeenCalledWith({ useIndexedDB: true, storageKey: cryptoStoreKey });
            expect(mockStartDehydration).toHaveBeenCalledWith({ onlyIfKeyCached: true, rehydrate: false });
        });

        it("should start crypto while the sync store is still opening", async () => {
            const client = testPeg.safeGet();
            let openStore!: () => void;
            client.store.startup = vi.fn(() => new Promise<void>((resolve) => (openStore = resolve)));
            const mockInitRustCrypto = vi.spyOn(client, "initRustCrypto").mockResolvedValue(undefined);

            const starting = testPeg.start();
            await vi.waitFor(() => expect(mockInitRustCrypto).toHaveBeenCalled());
            expect(client.startClient).not.toHaveBeenCalled();

            openStore();
            await starting;
            expect(client.startClient).toHaveBeenCalled();
        });

        it("prefetches server versions while the sync store is opening without adding a startup gate", async () => {
            const client = testPeg.safeGet();
            const store = Promise.withResolvers<void>();
            client.store.startup = vi.fn().mockReturnValue(store.promise);
            const versions = vi.spyOn(client, "getVersions").mockReturnValue(new Promise(() => {}));
            const starting = testPeg.start();
            expect(versions).toHaveBeenCalledTimes(1);
            expect(client.startClient).not.toHaveBeenCalled();
            store.resolve();
            await starting;
            expect(client.startClient).toHaveBeenCalled();
        });

        it("starts from what the server answered last time, and keeps its answer for the next start", async () => {
            const client = testPeg.safeGet();
            const first = { versions: ["v1.11"], unstable_features: {} };
            const second = { versions: ["v1.12"], unstable_features: {} };
            const getVersions = vi.spyOn(client, "getVersions").mockResolvedValue(first);
            await testPeg.start();
            expect(client.startClient).toHaveBeenLastCalledWith(
                expect.objectContaining({ lastServerVersions: undefined }),
            );

            getVersions.mockResolvedValue(second);
            await testPeg.start();
            expect(client.startClient).toHaveBeenLastCalledWith(expect.objectContaining({ lastServerVersions: first }));

            getVersions.mockReturnValue(new Promise(() => {}));
            await testPeg.start();
            expect(client.startClient).toHaveBeenLastCalledWith(
                expect.objectContaining({ lastServerVersions: second }),
            );
        });

        it("renews an expired access token before the first requests, while the local store opens", async () => {
            const client = testPeg.safeGet();
            const store = Promise.withResolvers<void>();
            client.store.startup = vi.fn().mockReturnValue(store.promise);
            const order: string[] = [];
            const refreshAccessToken = vi.fn(async () => {
                order.push("renew");
                return true;
            });
            Object.assign(client, { http: { refreshAccessToken } });
            vi.spyOn(client, "getPushRules").mockImplementation(async () => {
                order.push("push rules");
                return { global: {} };
            });
            localStorage.setItem(ACCESS_TOKEN_EXPIRY_STORAGE_KEY, String(Date.now() - 1000));
            AccessTokenRenewal.create(client);
            try {
                const starting = testPeg.start();
                expect(order).toEqual(["renew", "push rules"]);
                expect(client.startClient).not.toHaveBeenCalled();
                store.resolve();
                await starting;
            } finally {
                AccessTokenRenewal.stop(client);
                localStorage.removeItem(ACCESS_TOKEN_EXPIRY_STORAGE_KEY);
            }
        });

        it("fetches push rules while the local store opens and passes the pending result to sync", async () => {
            const client = testPeg.safeGet();
            const store = Promise.withResolvers<void>();
            client.store.startup = vi.fn().mockReturnValue(store.promise);
            const rules = { global: {} };
            const getPushRules = vi.spyOn(client, "getPushRules").mockResolvedValue(rules);
            const starting = testPeg.start();
            expect(getPushRules).toHaveBeenCalledOnce();
            expect(client.startClient).not.toHaveBeenCalled();
            store.resolve();
            await starting;
            const opts = vi.mocked(client.startClient).mock.calls[0][0]!;
            expect(opts.initialPushRules).toBeUndefined();
            await expect(opts.initialPushRulesPromise).resolves.toBe(rules);
        });

        it("starts regular sync while a push rules request is still pending", async () => {
            const client = testPeg.safeGet();
            // A homeserver that accepts the request but never answers must not hold cached startup.
            vi.spyOn(client, "getPushRules").mockReturnValue(new Promise(() => {}));
            await testPeg.start();
            expect(client.startClient).toHaveBeenCalledWith(
                expect.objectContaining({ initialPushRulesPromise: expect.any(Promise) }),
            );
        });

        it("passes pending push rules to native sync after the store and crypto are ready", async () => {
            const client = testPeg.safeGet();
            const store = Promise.withResolvers<void>();
            const crypto = Promise.withResolvers<void>();
            const rules = Promise.withResolvers<IPushRules>();
            client.store.startup = vi.fn().mockReturnValue(store.promise);
            vi.spyOn(client, "initRustCrypto").mockReturnValue(crypto.promise);
            vi.spyOn(client, "getPushRules").mockReturnValue(rules.promise);
            const getValue = SettingsStore.getValue.bind(SettingsStore);
            vi.spyOn(SettingsStore, "getValue").mockImplementation((name, ...args) => {
                if (name === "feature_simplified_sliding_sync") return true;
                return getValue(name, ...args);
            });
            vi.spyOn(SlidingSyncManager.instance, "setup").mockResolvedValue(undefined);

            const starting = testPeg.start();
            store.resolve();
            await vi.waitFor(() => expect(client.initRustCrypto).toHaveBeenCalled());
            expect(client.startClient).not.toHaveBeenCalled();
            crypto.resolve();
            await starting;

            const opts = vi.mocked(client.startClient).mock.calls[0][0]!;
            expect(opts.initialPushRules).toBeUndefined();
            expect(opts.initialPushRulesPromise).toBeInstanceOf(Promise);
            rules.resolve({ global: {} });
            await expect(opts.initialPushRulesPromise).resolves.toEqual({ global: {} });
        });

        it("leaves failed push-rule prefetches to the SDK retry path", async () => {
            vi.spyOn(testPeg.safeGet(), "getPushRules").mockRejectedValueOnce(new Error("Offline"));
            await testPeg.start();
            const opts = vi.mocked(testPeg.safeGet().startClient).mock.calls[0][0]!;
            await expect(opts.initialPushRulesPromise).resolves.toBeUndefined();
        });

        it("does not fetch push rules for a guest", async () => {
            vi.spyOn(testPeg.safeGet(), "isGuest").mockReturnValue(true);
            const getPushRules = vi.spyOn(testPeg.safeGet(), "getPushRules");
            await testPeg.start();
            expect(getPushRules).not.toHaveBeenCalled();
        });

        it("handles a failed versions prefetch without aborting local startup", async () => {
            const error = new Error("Offline");
            vi.spyOn(testPeg.safeGet(), "getVersions").mockRejectedValueOnce(error);
            vi.spyOn(SlidingSyncManager.instance, "checkSupport").mockResolvedValue(undefined);
            const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
            await testPeg.start();
            expect(testPeg.safeGet().startClient).toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith("Unable to prefetch server versions; startup will retry", error);
        });

        it("should not wait for the server to answer about dehydration before syncing", async () => {
            vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);
            vi.spyOn(testPeg.safeGet(), "getCrypto").mockReturnValue({
                isDehydrationSupported: vi.fn().mockReturnValue(new Promise(() => {})),
                setDeviceIsolationMode: vi.fn(),
            } as any);

            await testPeg.start();
            expect(testPeg.safeGet().startClient).toHaveBeenCalled();
        });

        it("should initialise the rust crypto library for an existing login", async () => {
            const mockInitRustCrypto = vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);

            await testPeg.start();
            expect(mockInitRustCrypto).toHaveBeenCalledTimes(1);
        });

        describe("whether cross-signing was ready before syncing", () => {
            let isCrossSigningReady: Mock<() => Promise<boolean>>;

            beforeEach(() => {
                const client = testPeg.safeGet();
                vi.spyOn(client, "initRustCrypto").mockResolvedValue(undefined);
                isCrossSigningReady = vi.fn(async () => {
                    expect(client.startClient).not.toHaveBeenCalled();
                    return true;
                });
                vi.spyOn(client, "getCrypto").mockReturnValue({
                    isCrossSigningReady,
                    isDehydrationSupported: vi.fn().mockResolvedValue(false),
                    setDeviceIsolationMode: vi.fn(),
                } as unknown as CryptoApi);
                SdkConfig.put({ force_verification: true });
                localStorage.setItem("force_verification_on_at_login", "true");
            });

            afterEach(() => {
                SdkConfig.reset();
                localStorage.removeItem("force_verification_on_at_login");
            });

            it("is asked as crypto starts", async () => {
                await expect(testPeg.crossSigningReadyBeforeSync()).resolves.toBe(false);
                await testPeg.start();
                await expect(testPeg.crossSigningReadyBeforeSync()).resolves.toBe(true);
                expect(isCrossSigningReady).toHaveBeenCalledTimes(1);
            });

            it("is no when it cannot be told", async () => {
                isCrossSigningReady.mockRejectedValue(new Error("Offline"));
                await testPeg.start();
                await expect(testPeg.crossSigningReadyBeforeSync()).resolves.toBe(false);
            });

            it("is not asked on a device that need not be verified", async () => {
                localStorage.removeItem("force_verification_on_at_login");
                await testPeg.start();
                expect(isCrossSigningReady).not.toHaveBeenCalled();
            });
        });

        it("should refuse to start a session which still has an unmigrated legacy crypto store", async () => {
            vi.spyOn(StorageManager, "hasUnmigratedLegacyCryptoStore").mockResolvedValue(true);
            const mockInitRustCrypto = vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);

            await expect(testPeg.start()).rejects.toThrow(LegacyCryptoStoreError);
            expect(mockInitRustCrypto).not.toHaveBeenCalled();
        });

        it("should poll the client well-known by default", async () => {
            vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);
            const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);

            await testPeg.start();

            const opts = startClient.mock.calls[0][0];
            expect(opts?.clientWellKnownPollPeriod).toBe(2 * 60 * 60);
        });

        it("should not poll the client well-known when enable_client_well_known_lookups is false", async () => {
            const sdkConfigGet = SdkConfig.get;
            vi.spyOn(SdkConfig, "get").mockImplementation((key?: any, altCaseName?: string): any => {
                if (key === "enable_client_well_known_lookups") return false;
                return sdkConfigGet(key, altCaseName);
            });
            vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);
            const startClient = vi.spyOn(testPeg.safeGet(), "startClient").mockResolvedValue(undefined);

            await testPeg.start();

            const opts = startClient.mock.calls[0][0];
            expect(opts?.clientWellKnownPollPeriod).toBeUndefined();
        });

        describe("client well-known lookups", () => {
            const WELL_KNOWN_URL = "https://example.com/.well-known/matrix/client";

            beforeEach(() => {
                // Use a real MatrixClient and really start it: these tests exist to observe what the SDK
                // requests over the network, which mocking `startClient` (as above) cannot see. This is
                // what caught matrix-js-sdk fetching the well-known despite `clientWellKnownPollPeriod`
                // being unset.
                testPeg = new PegClass();
                testPeg.set(
                    createClientWithCreds({
                        homeserverUrl: "http://example.com",
                        userId: "@user:example.com",
                        deviceId: "DEVICE",
                        accessToken: "token",
                    }),
                );
                vi.spyOn(testPeg.safeGet(), "initRustCrypto").mockResolvedValue(undefined);
            });

            afterEach(() => {
                testPeg.get()?.stopClient();
                testPeg.unset();
            });

            async function requestedUrls(): Promise<string[]> {
                await fetchMock.callHistory.flush();
                return fetchMock.callHistory.calls().map((call) => call.url);
            }

            it("shares the prefetched versions request with the SDK startup", async () => {
                await testPeg.start();
                const urls = await requestedUrls();
                expect(urls.filter((url) => url.endsWith("/_matrix/client/versions"))).toHaveLength(1);
            });

            it("requests the client well-known on startup by default", async () => {
                await testPeg.start();

                expect(await requestedUrls()).toContain(WELL_KNOWN_URL);
            });

            it("never requests the client well-known when enable_client_well_known_lookups is false", async () => {
                const sdkConfigGet = SdkConfig.get;
                vi.spyOn(SdkConfig, "get").mockImplementation((key?: any, altCaseName?: string): any => {
                    if (key === "enable_client_well_known_lookups") return false;
                    return sdkConfigGet(key, altCaseName);
                });

                await testPeg.start();

                expect(await requestedUrls()).not.toContainEqual(expect.stringContaining("/.well-known/matrix/"));
            });
        });
    });

    describe("native SDK transport before push rules", () => {
        const roomId = "!large:example.com";
        const rules: IPushRules = { global: {} };
        const response: MSC3575SlidingSyncResponse = {
            pos: "first",
            lists: {},
            rooms: {
                [roomId]: {
                    name: "Large room",
                    initial: true,
                    required_state: [],
                    timeline: [
                        {
                            event_id: "$message",
                            sender: "@member:example.com",
                            origin_server_ts: 1,
                            type: "m.room.message",
                            content: { msgtype: "m.text", body: "Ready" },
                        },
                    ],
                },
            },
            extensions: {
                probe: {},
                e2ee: { device_one_time_keys_count: { signed_curve25519: 50 } },
                to_device: { events: [], next_batch: "devices" },
            },
        };

        function setup(initialRules: Promise<IPushRules | undefined>) {
            const client = createClientWithCreds({
                homeserverUrl: "http://example.com",
                userId: "@user:example.com",
                accessToken: "token",
            });
            const http = Promise.withResolvers<MSC3575SlidingSyncResponse>();
            const request = vi.spyOn(client, "slidingSync").mockImplementation((_body, _url, signal) => {
                signal?.addEventListener("abort", () => http.reject(new DOMException("Stopped", "AbortError")), {
                    once: true,
                });
                return http.promise;
            });
            const fetchRules = vi.spyOn(client, "getPushRules").mockResolvedValue(rules);
            const sliding = new SlidingSync(client.baseUrl, new Map(), {}, client, 20_000);
            const crypto = {
                processSyncChanges: vi.fn().mockResolvedValue([]),
                onCryptoEvent: vi.fn().mockResolvedValue(undefined),
                onSyncCompleted: vi.fn(),
                markAllTrackedUsersAsDirty: vi.fn().mockResolvedValue(undefined),
            };
            const api = new SlidingSyncSdk(
                sliding,
                client,
                { initialPushRulesPromise: initialRules },
                { logger, cryptoCallbacks: crypto },
            );
            const preProcess = vi.fn().mockResolvedValue(undefined);
            sliding.registerExtension({
                name: () => "probe",
                when: () => ExtensionState.PreProcess,
                onRequest: async () => ({}),
                onResponse: preProcess,
            });
            const lifecycle = vi.fn();
            const roomData = vi.fn();
            sliding.on(SlidingSyncEvent.Lifecycle, lifecycle);
            sliding.on(SlidingSyncEvent.RoomData, roomData);
            sliding.on(SlidingSyncEvent.Lifecycle, (state) => {
                if (state === SlidingSyncState.Complete) api.stop();
            });
            return { client, api, http, request, fetchRules, preProcess, lifecycle, roomData, crypto };
        }

        it("sends HTTP while push rules are pending and gates lifecycle, extensions and room events", async () => {
            const pending = Promise.withResolvers<IPushRules>();
            const fixture = setup(pending.promise);
            const running = fixture.api.sync();
            await vi.waitFor(() => expect(fixture.request).toHaveBeenCalledOnce());
            fixture.http.resolve(response);
            await Promise.resolve();
            await Promise.resolve();
            expect(fixture.lifecycle).not.toHaveBeenCalled();
            expect(fixture.preProcess).not.toHaveBeenCalled();
            expect(fixture.roomData).not.toHaveBeenCalled();
            expect(fixture.client.getRoom(roomId)).toBeNull();
            expect(fixture.crypto.processSyncChanges).not.toHaveBeenCalled();
            expect(fixture.crypto.markAllTrackedUsersAsDirty).toHaveBeenCalledOnce();
            expect(fixture.request.mock.calls[0][0].extensions).toMatchObject({
                e2ee: { enabled: true },
                to_device: { enabled: true },
            });

            pending.resolve(rules);
            await running;
            expect(fixture.client.pushRules).toBe(rules);
            expect(fixture.fetchRules).not.toHaveBeenCalled();
            expect(fixture.lifecycle).toHaveBeenCalledWith(SlidingSyncState.RequestFinished, response, undefined);
            expect(fixture.preProcess).toHaveBeenCalledOnce();
            expect(fixture.crypto.processSyncChanges).toHaveBeenCalledOnce();
            expect(fixture.crypto.processSyncChanges).toHaveBeenCalledWith(
                expect.objectContaining({
                    oneTimeKeysCounts: { signed_curve25519: 50 },
                    toDeviceEvents: [],
                    useMsc4186: true,
                }),
            );
            expect(fixture.roomData).toHaveBeenCalledOnce();
            expect(fixture.client.getRoom(roomId)?.getLiveTimeline().getEvents()[0].getContent().body).toBe("Ready");
        });

        it("still completes crypto processing before publishing room data", async () => {
            const fixture = setup(Promise.resolve(rules));
            const cryptoReady = Promise.withResolvers<[]>();
            fixture.crypto.processSyncChanges.mockReturnValue(cryptoReady.promise);
            const running = fixture.api.sync();
            await vi.waitFor(() => expect(fixture.request).toHaveBeenCalledOnce());
            fixture.http.resolve(response);
            await vi.waitFor(() => expect(fixture.crypto.processSyncChanges).toHaveBeenCalledOnce());
            expect(fixture.roomData).not.toHaveBeenCalled();
            expect(fixture.client.getRoom(roomId)).toBeNull();
            cryptoReady.resolve([]);
            await running;
            expect(fixture.roomData).toHaveBeenCalledOnce();
        });

        it("retries missing or failed prefetched rules before processing the buffered response", async () => {
            const pending = Promise.withResolvers<IPushRules | undefined>();
            const retry = Promise.withResolvers<IPushRules>();
            const fixture = setup(pending.promise);
            fixture.fetchRules.mockRejectedValueOnce(new Error("Offline")).mockReturnValueOnce(retry.promise);
            const running = fixture.api.sync();
            await vi.waitFor(() => expect(fixture.request).toHaveBeenCalledOnce());
            fixture.http.resolve(response);
            pending.resolve(undefined);
            // The retry after a failed attempt waits a second rather than asking again at once.
            await vi.waitFor(() => expect(fixture.fetchRules).toHaveBeenCalledTimes(2), { timeout: 3000 });
            expect(fixture.lifecycle).not.toHaveBeenCalled();
            retry.resolve(rules);
            await running;
            expect(fixture.client.pushRules).toBe(rules);
            expect(fixture.roomData).toHaveBeenCalledOnce();
        });

        it("stops on a terminal push-rule error without processing the buffered response", async () => {
            const pending = Promise.withResolvers<IPushRules | undefined>();
            const fixture = setup(pending.promise);
            const error = new MatrixError({ errcode: "M_UNKNOWN_TOKEN", error: "Expired" });
            fixture.fetchRules.mockRejectedValue(error);
            const syncState = vi.fn();
            fixture.client.on(ClientEvent.Sync, syncState);
            const running = fixture.api.sync();
            await vi.waitFor(() => expect(fixture.request).toHaveBeenCalledOnce());
            fixture.http.resolve(response);
            pending.resolve(undefined);
            await running;
            expect(fixture.fetchRules).toHaveBeenCalledOnce();
            expect(syncState).toHaveBeenCalledWith("ERROR", null, { error });
            expect(fixture.lifecycle).not.toHaveBeenCalled();
            expect(fixture.preProcess).not.toHaveBeenCalled();
            expect(fixture.roomData).not.toHaveBeenCalled();
            expect(fixture.client.getRoom(roomId)).toBeNull();
        });

        it.each([false, true])("settles stop while startup is pending (HTTP received: %s)", async (received) => {
            const pending = Promise.withResolvers<IPushRules | undefined>();
            const fixture = setup(pending.promise);
            const running = fixture.api.sync();
            await vi.waitFor(() => expect(fixture.request).toHaveBeenCalledOnce());
            if (received) fixture.http.resolve(response);
            await Promise.resolve();
            fixture.api.stop();
            await running;
            pending.resolve(undefined);
            await Promise.resolve();
            await Promise.resolve();
            expect(fixture.fetchRules).not.toHaveBeenCalled();
            expect(fixture.client.pushRules).toBeUndefined();
            expect(fixture.lifecycle).not.toHaveBeenCalled();
            expect(fixture.preProcess).not.toHaveBeenCalled();
            expect(fixture.roomData).not.toHaveBeenCalled();
        });
    });

    describe.each(["regular", "sliding"])("%s SDK push-rule startup", (protocol) => {
        it("consumes prefetched rules once and fetches fresh rules on a later startup", async () => {
            const client = createClientWithCreds({
                homeserverUrl: "http://example.com",
                userId: "@user:example.com",
                accessToken: "token",
            });
            const initialRules = { global: {} };
            const laterRules = { global: {} };
            const fetchRules = vi.spyOn(client, "getPushRules").mockResolvedValue(laterRules);
            const sliding = new SlidingSync(client.baseUrl, new Map(), {}, client, 20_000);
            vi.spyOn(sliding, "start").mockImplementation(async (ready) => {
                await ready;
            });
            const api =
                protocol === "sliding"
                    ? new SlidingSyncSdk(sliding, client, { initialPushRules: initialRules }, { logger })
                    : new SyncApi(client, { initialPushRules: initialRules }, { logger });
            const loadRules = (): Promise<void> =>
                protocol === "sliding"
                    ? (api as SlidingSyncSdk).sync()
                    : // The regular sync loop runs indefinitely; exercise its actual startup rule gate directly.
                      (api as unknown as { getPushRules: () => Promise<void> }).getPushRules();
            await loadRules();
            expect(fetchRules).not.toHaveBeenCalled();
            expect(client.pushRules).toBe(initialRules);
            await loadRules();
            expect(fetchRules).toHaveBeenCalledOnce();
            expect(client.pushRules).toBe(laterRules);
        });
    });
});
