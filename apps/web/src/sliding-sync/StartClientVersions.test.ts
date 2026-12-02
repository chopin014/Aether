/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { createClientWithCreds } from "../utils/createMatrixClient";

/** The sync engine the client built, once starting reached that far. */
const syncApi = (client: MatrixClient): unknown => (client as unknown as { syncApi?: unknown }).syncApi;

describe("starting the client while the server is slow to give its versions", () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function makeClient(versions: Promise<never> | Promise<{ versions: string[] }>): MatrixClient {
        const client = createClientWithCreds({
            homeserverUrl: "https://example.org",
            userId: "@a:example.org",
            accessToken: "token",
        });
        vi.spyOn(client, "getVersions").mockReturnValue(versions as never);
        vi.spyOn(client, "doesServerSupportThread").mockResolvedValue({
            threads: 0,
            list: 0,
            fwdPagination: 0,
        } as never);
        vi.spyOn(client, "getPushRules").mockReturnValue(new Promise(() => {}));
        vi.spyOn(client.http, "authedRequest").mockReturnValue(new Promise(() => {}));
        return client;
    }

    it("starts syncing without the versions once it has waited long enough", async () => {
        vi.useFakeTimers();
        const client = makeClient(new Promise<never>(() => {}));
        const starting = client.startClient({ pollTimeout: 1 });
        await vi.advanceTimersByTimeAsync(4_000);
        expect(syncApi(client)).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1_000);
        await starting;
        expect(syncApi(client)).toBeDefined();
        client.stopClient();
    });

    it("starts syncing as soon as the versions arrive", async () => {
        const client = makeClient(Promise.resolve({ versions: ["v1.11"] }));
        await client.startClient({ pollTimeout: 1 });
        expect(syncApi(client)).toBeDefined();
        client.stopClient();
    });
});
