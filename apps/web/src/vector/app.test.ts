/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom
// @vitest-environment-options {"url": "https://app.element.io/#/room/#room:server"}

import { vi, describe, it, expect, afterAll, afterEach, beforeEach } from "vitest";
import fetchMock from "@fetch-mock/vitest";
import { MatrixClient } from "matrix-js-sdk/src/matrix";
import { mockPlatformPeg, unmockPlatformPeg } from "test-utils";
import { makeDelegatedAuthMetadata } from "test-utils/auth";
import { type RefCallback } from "react";

import { loadApp } from "./app.tsx";
import SdkConfig from "../SdkConfig.ts";
import PlatformPeg from "../PlatformPeg.ts";
import { serverConfigChecked, setPendingServerConfigCheck } from "../utils/ServerConfigCheck.ts";
import type MatrixChat from "../components/structures/MatrixChat.tsx";

const defaultConfig = {
    default_hs_url: "https://synapse",
};
const issuer = "https://auth.org/";

describe("sso_redirect_options", () => {
    beforeEach(() => {
        SdkConfig.reset();
        mockPlatformPeg({ getDefaultDeviceDisplayName: vi.fn(), startSingleSignOn: vi.fn() });
    });

    afterAll(() => {
        unmockPlatformPeg();
    });

    describe("immediate", () => {
        beforeEach(() => {
            SdkConfig.put({
                ...defaultConfig,
                sso_redirect_options: { immediate: true },
                // Avoid testing dynamic client registration
                oidc_static_clients: { [issuer]: { client_id: "12345" } },
            });
            // Signal we support v1.1 to pass the minimum js-sdk compatibility bar
            // Signal we support v1.15 to use stable Native OAuth2 support
            fetchMock.get("https://synapse/_matrix/client/versions", { versions: ["v1.1", "v1.15"] });
        });

        it("should redirect for legacy SSO", async () => {
            fetchMock.getOnce("https://synapse/_matrix/client/v3/login", {
                flows: [{ stages: ["m.login.sso"] }],
            });

            const startSingleSignOnSpy = vi.spyOn(PlatformPeg.get()!, "startSingleSignOn");

            await loadApp({}, vi.fn() as RefCallback<MatrixChat>);
            expect(startSingleSignOnSpy).toHaveBeenCalledWith(expect.any(MatrixClient), "sso", "/room/#room:server");
        });

        it("should redirect for native OAuth2", async () => {
            const authConfig = {
                ...makeDelegatedAuthMetadata(issuer),
                response_modes_supported: ["query", "fragment"],
            };
            fetchMock.get("https://synapse/_matrix/client/v1/auth_metadata", authConfig);

            const startOAuthLoginSpy = vi.spyOn(window.location, "href", "set");

            await loadApp({}, vi.fn() as RefCallback<MatrixChat>);
            expect(startOAuthLoginSpy).toHaveBeenCalledWith(
                "https://auth.org/auth?response_type=code&response_mode=fragment&client_id=12345&redirect_uri=https%3A%2F%2Fapp.element.io%2F%3Fno_universal_links%3Dtrue&scope=urn%3Amatrix%3Aclient%3Aapi%3A*+urn%3Amatrix%3Aclient%3Adevice%3AefiPqpMRMw&state=38QgU2PomxwKpa6hpi3YEetmBG4yVCeE&code_challenge_method=S256&code_challenge=K7YiVESe7aP10nby6-SgZB3z4qblEkAKhrONGnqQN7k",
            );
        });
    });

    describe("configured homeserver startup", () => {
        it("starts authentication discovery before the configured server's versions request finishes", async () => {
            SdkConfig.put({
                default_server_config: {
                    "m.homeserver": { base_url: "https://synapse", server_name: "matrix.org" },
                },
            });
            const versions = Promise.withResolvers<{ versions: string[] }>();
            fetchMock.get("https://synapse/_matrix/client/versions", () => versions.promise);
            fetchMock.get("https://synapse/_matrix/client/v1/auth_metadata", makeDelegatedAuthMetadata(issuer));

            const loading = loadApp({}, vi.fn() as RefCallback<MatrixChat>);
            await vi.waitFor(() => {
                expect(fetchMock.callHistory.called("https://synapse/_matrix/client/versions")).toBe(true);
                expect(fetchMock.callHistory.called("https://synapse/_matrix/client/v1/auth_metadata")).toBe(true);
            });
            versions.resolve({ versions: ["v1.1", "v1.15"] });
            await loading;
            expect(SdkConfig.get("validated_server_config")).toEqual(
                expect.objectContaining({
                    hsUrl: "https://synapse",
                    hsName: "matrix.org",
                    hsNameIsDifferent: true,
                    isNameResolvable: true,
                    delegatedAuthentication: expect.objectContaining({ issuer }),
                }),
            );
        });

        it("retains invalid configured-server errors", async () => {
            SdkConfig.put({ default_server_config: { "m.homeserver": { base_url: "banana" } } });
            await expect(loadApp({}, vi.fn() as RefCallback<MatrixChat>)).rejects.toThrow();
            expect(fetchMock.callHistory.called("https://synapse/_matrix/client/v1/auth_metadata")).toBe(false);
        });

        describe("with a signed-in session", () => {
            beforeEach(() => {
                localStorage.setItem("mx_hs_url", "https://session.example");
                localStorage.setItem("mx_user_id", "@alice:session.example");
                localStorage.setItem("mx_has_access_token", "true");
                SdkConfig.put({
                    default_server_config: {
                        "m.homeserver": { base_url: "https://synapse/", server_name: "matrix.org" },
                    },
                });
            });

            afterEach(() => {
                localStorage.clear();
                setPendingServerConfigCheck(undefined);
            });

            it("starts the app before the default server answers, and checks it in the background", async () => {
                const versions = Promise.withResolvers<{ versions: string[] }>();
                fetchMock.get("https://synapse/_matrix/client/versions", () => versions.promise);
                fetchMock.get("https://synapse/_matrix/client/v1/auth_metadata", makeDelegatedAuthMetadata(issuer));

                await loadApp({}, vi.fn() as RefCallback<MatrixChat>);
                expect(SdkConfig.get("validated_server_config")).toEqual({
                    hsUrl: "https://synapse",
                    hsName: "matrix.org",
                    hsNameIsDifferent: true,
                    isUrl: "",
                    isDefault: true,
                    isNameResolvable: true,
                    warning: "",
                });

                versions.resolve({ versions: ["v1.1", "v1.15"] });
                await serverConfigChecked();
                expect(SdkConfig.get("validated_server_config")).toEqual(
                    expect.objectContaining({
                        hsUrl: "https://synapse",
                        delegatedAuthentication: expect.objectContaining({ issuer }),
                    }),
                );
            });

            it("waits for the default server when the session was logged out by its server", async () => {
                localStorage.setItem("mx_soft_logout", "true");
                const versions = Promise.withResolvers<{ versions: string[] }>();
                fetchMock.get("https://synapse/_matrix/client/versions", () => versions.promise);
                fetchMock.get("https://synapse/_matrix/client/v1/auth_metadata", makeDelegatedAuthMetadata(issuer));

                let loaded = false;
                const loading = loadApp({}, vi.fn() as RefCallback<MatrixChat>).then(() => (loaded = true));
                await vi.waitFor(() =>
                    expect(fetchMock.callHistory.called("https://synapse/_matrix/client/versions")).toBe(true),
                );
                expect(loaded).toBe(false);
                versions.resolve({ versions: ["v1.1", "v1.15"] });
                await loading;
                expect(SdkConfig.get("validated_server_config")?.delegatedAuthentication).toBeDefined();
            });
        });
    });
});
