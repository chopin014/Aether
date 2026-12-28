// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { keepServerVersions } from "../../utils/lastServerVersions";
import { serverVersionsForMedia } from "./serverVersionsForMedia";

describe("serverVersionsForMedia", () => {
    const current = { versions: ["v1.12"], unstable_features: {} };
    const getVersions = vi.fn();
    const client = { baseUrl: "https://example.org", getVersions } as unknown as MatrixClient;

    beforeEach(() => {
        localStorage.clear();
        getVersions.mockReset().mockResolvedValue(current);
        vi.spyOn(MatrixClientPeg, "get").mockReturnValue(client);
    });

    afterEach(() => vi.restoreAllMocks());

    it("does not ask a server known to offer authenticated media", async () => {
        const last = { versions: ["v1.10", "v1.11"], unstable_features: {} };
        keepServerVersions(client, last);
        await expect(serverVersionsForMedia()).resolves.toEqual(last);
        expect(getVersions).not.toHaveBeenCalled();
    });

    it("asks a server that did not offer it before, or was not asked yet", async () => {
        await expect(serverVersionsForMedia()).resolves.toEqual(current);
        keepServerVersions(client, { versions: ["v1.10"], unstable_features: {} });
        await expect(serverVersionsForMedia()).resolves.toEqual(current);
        expect(getVersions).toHaveBeenCalledTimes(2);
    });

    it("answers without versions when the server cannot be asked, or nobody is signed in", async () => {
        getVersions.mockRejectedValue(new Error("Offline"));
        await expect(serverVersionsForMedia()).resolves.toBeUndefined();
        vi.mocked(MatrixClientPeg.get).mockReturnValue(null);
        await expect(serverVersionsForMedia()).resolves.toBeUndefined();
    });
});
