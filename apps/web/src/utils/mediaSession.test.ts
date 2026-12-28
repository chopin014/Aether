// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import type BasePlatform from "../BasePlatform";
import PlatformPeg from "../PlatformPeg";
import { keepServerVersions } from "./lastServerVersions";
import { endMediaSession, shareMediaSession } from "./mediaSession";
import { persistAccessTokenExpiry } from "./tokens/AccessTokenRenewal";

describe("shareMediaSession", () => {
    const homeserverUrl = "https://example.org";
    const setMediaSession = vi.fn();
    const client = {
        baseUrl: homeserverUrl,
        getHomeserverUrl: () => homeserverUrl,
        getAccessToken: () => "stored",
    } as unknown as MatrixClient;

    beforeEach(() => {
        localStorage.clear();
        setMediaSession.mockReset();
        vi.spyOn(PlatformPeg, "get").mockReturnValue({ setMediaSession } as unknown as BasePlatform);
        keepServerVersions(client, { versions: ["v1.11"], unstable_features: {} });
    });

    afterEach(() => vi.restoreAllMocks());

    it("tells the session, the token a refresh gave, and its end", () => {
        persistAccessTokenExpiry(new Date(Date.now() + 60_000));
        shareMediaSession(client);
        expect(setMediaSession).toHaveBeenLastCalledWith({ homeserverUrl, accessToken: "stored" });
        shareMediaSession(client, "refreshed");
        expect(setMediaSession).toHaveBeenLastCalledWith({ homeserverUrl, accessToken: "refreshed" });
        endMediaSession();
        expect(setMediaSession).toHaveBeenLastCalledWith(undefined);
    });

    it("does not tell a token that has expired, but does tell the one that replaces it", () => {
        persistAccessTokenExpiry(new Date(Date.now() - 1));
        shareMediaSession(client);
        expect(setMediaSession).toHaveBeenLastCalledWith(undefined);
        shareMediaSession(client, "refreshed");
        expect(setMediaSession).toHaveBeenLastCalledWith({ homeserverUrl, accessToken: "refreshed" });
    });

    it.each([{ versions: ["v1.10"], unstable_features: {} }, undefined])(
        "does not tell a session whose server is not known to offer authenticated media: %j",
        (answer) => {
            localStorage.clear();
            if (answer) keepServerVersions(client, answer);
            shareMediaSession(client);
            expect(setMediaSession).toHaveBeenLastCalledWith(undefined);
        },
    );
});
