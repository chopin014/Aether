// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
    FeatureSupport,
    type IServerVersions,
    type IStartClientOpts,
    type MatrixClient,
    Thread,
} from "matrix-js-sdk/src/matrix";
import { Feature, ServerSupport } from "matrix-js-sdk/src/feature";
// These tests cover Aether's patch to how the SDK starts, so they use the real implementation.
// oxlint-disable-next-line no-restricted-imports
import { SyncApi } from "matrix-js-sdk/src/sync";
// oxlint-disable-next-line no-restricted-imports
import { RustCrypto } from "matrix-js-sdk/src/rust-crypto/rust-crypto";

import { createClientWithCreds } from "./createMatrixClient";

describe("starting a client from the server's last versions", () => {
    let client: MatrixClient;

    afterEach(() => {
        client.stopClient();
        vi.restoreAllMocks();
    });

    /** Start a client whose server answers when `answer` is called, and say whether sync has started so far. */
    function start(opts: IStartClientOpts): { answer: (versions: IServerVersions) => void; sync: unknown } {
        client = createClientWithCreds({
            homeserverUrl: "https://example.org",
            userId: "@alice:example.org",
            accessToken: "token",
        });
        const { promise, resolve } = Promise.withResolvers<IServerVersions>();
        // Only the versions are answered: the client's other startup requests wait forever.
        vi.spyOn(client.http, "authedRequest").mockImplementation(((_method: unknown, path: string) =>
            path === "/_matrix/client/versions" ? promise : new Promise(() => {})) as never);
        const sync = vi.spyOn(SyncApi.prototype, "sync").mockResolvedValue(undefined);
        void client.startClient(opts);
        return { answer: resolve, sync };
    }

    it("syncs before the server answers, and then uses the current answer", async () => {
        const { answer, sync } = start({
            lastServerVersions: { versions: ["v1.3"], unstable_features: { "org.matrix.msc3440": true } },
        });
        await vi.waitFor(() => expect(sync).toHaveBeenCalled());
        expect(Thread.hasServerSideSupport).toBe(FeatureSupport.Experimental);
        expect(client.canSupport.get(Feature.RelationsRecursion)).toBe(ServerSupport.Unsupported);

        answer({ versions: ["v1.4", "v1.10"], unstable_features: {} });
        await vi.waitFor(() => expect(Thread.hasServerSideSupport).toBe(FeatureSupport.Stable));
        expect(client.canSupport.get(Feature.RelationsRecursion)).toBe(ServerSupport.Stable);
    });

    it("asks for the unread threads of a server that did not count them before", async () => {
        const { sync } = start({ lastServerVersions: { versions: ["v1.3"], unstable_features: {} } });
        await vi.waitFor(() => expect(sync).toHaveBeenCalled());
        expect(client.canSupport.get(Feature.ThreadUnreadNotifications)).toBeUndefined();
    });

    it("waits for the server when it has not answered on this device before", async () => {
        const { answer, sync } = start({});
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(sync).not.toHaveBeenCalled();
        answer({ versions: ["v1.4", "v1.10"], unstable_features: {} });
        await vi.waitFor(() => expect(sync).toHaveBeenCalled());
    });
});

describe("asking whether cross-signing is ready", () => {
    /** Ask on a device with the given identity and keys; secret storage counts how often it is read. */
    async function ask(device: {
        verified?: boolean;
        cached: boolean;
        stored: boolean;
    }): Promise<{ ready: boolean; reads: number }> {
        const getDefaultKeyId = vi.fn(async () => (device.stored ? "key" : null));
        const crypto = Object.assign(Object.create(RustCrypto.prototype), {
            getOwnIdentity: async () =>
                device.verified === undefined ? undefined : { isVerified: () => device.verified, free: () => {} },
            getOlmMachineOrThrow: () => ({
                crossSigningStatus: async () => ({
                    hasMaster: device.cached,
                    hasSelfSigning: device.cached,
                    hasUserSigning: device.cached,
                    free: () => {},
                }),
            }),
            secretStorage: { getDefaultKeyId, isStored: async () => ({ key: {} }) },
        }) as Pick<RustCrypto, "isCrossSigningReady">;
        return { ready: await crypto.isCrossSigningReady(), reads: getDefaultKeyId.mock.calls.length };
    }

    it("does not read secret storage when this device holds the keys", async () => {
        expect(await ask({ verified: true, cached: true, stored: false })).toEqual({ ready: true, reads: 0 });
    });

    it("looks for keys this device does not hold in secret storage", async () => {
        expect(await ask({ verified: true, cached: false, stored: true })).toEqual({ ready: true, reads: 1 });
        expect(await ask({ verified: true, cached: false, stored: false })).toEqual({ ready: false, reads: 1 });
    });

    it.each([false, undefined])("is not ready with an identity that is not trusted: %s", async (verified) => {
        expect(await ask({ verified, cached: true, stored: true })).toEqual({ ready: false, reads: 0 });
    });
});
