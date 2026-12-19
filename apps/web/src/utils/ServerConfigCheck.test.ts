import { afterEach, describe, expect, it } from "vitest";

import { type IConfigOptions } from "../IConfigOptions";
import SdkConfig from "../SdkConfig";
import {
    applyCheckedServerConfig,
    isServerConfigCheckPending,
    provisionalServerConfig,
    serverConfigChecked,
    setPendingServerConfigCheck,
} from "./ServerConfigCheck";
import { type ValidatedServerConfig } from "./ValidatedServerConfig";

const config = (options: Partial<IConfigOptions>): IConfigOptions => options as IConfigOptions;

describe("provisionalServerConfig", () => {
    it("takes the homeserver from default_server_config", () => {
        expect(
            provisionalServerConfig(
                config({
                    default_server_config: {
                        "m.homeserver": { base_url: "https://matrix-client.matrix.org/", server_name: "matrix.org" },
                        "m.identity_server": { base_url: "https://vector.im" },
                    },
                }),
            ),
        ).toEqual({
            hsUrl: "https://matrix-client.matrix.org",
            hsName: "matrix.org",
            hsNameIsDifferent: true,
            isUrl: "https://vector.im",
            isDefault: true,
            isNameResolvable: true,
            warning: "",
        });
    });

    it("names the homeserver by its host without a server name", () => {
        expect(
            provisionalServerConfig(config({ default_hs_url: "https://hs.example.org", default_is_url: "https://is" })),
        ).toEqual(expect.objectContaining({ hsName: "hs.example.org", hsNameIsDifferent: false, isUrl: "https://is" }));
    });

    it.each([
        ["a server to look up", { default_server_name: "matrix.org" }],
        ["both kinds of server", { default_hs_url: "https://a", default_server_config: { "m.homeserver": {} } }],
        ["no server", {}],
        ["an invalid URL", { default_hs_url: "banana" }],
        ["a URL that is not http", { default_hs_url: "ftp://hs.example.org" }],
    ])("leaves %s to the usual check", (_name, options) => {
        expect(provisionalServerConfig(config(options as Partial<IConfigOptions>))).toBeUndefined();
    });
});

describe("serverConfigChecked", () => {
    afterEach(() => setPendingServerConfigCheck(undefined));

    it("resolves at once when nothing is being checked", async () => {
        await expect(serverConfigChecked()).resolves.toBeUndefined();
    });

    it("waits for the check, and does not reject when it fails", async () => {
        const check = Promise.withResolvers<ValidatedServerConfig | undefined>();
        setPendingServerConfigCheck(check.promise);
        let done = false;
        const waiting = serverConfigChecked().then(() => (done = true));
        await Promise.resolve();
        expect(done).toBe(false);

        check.reject(new Error("offline"));
        await expect(waiting).resolves.toBe(true);
    });

    it("says whether the check is still running", async () => {
        expect(isServerConfigCheckPending()).toBe(false);
        const check = Promise.withResolvers<ValidatedServerConfig | undefined>();
        setPendingServerConfigCheck(check.promise);
        expect(isServerConfigCheckPending()).toBe(true);

        check.reject(new Error("offline"));
        await serverConfigChecked();
        expect(isServerConfigCheckPending()).toBe(false);
    });
});

describe("applyCheckedServerConfig", () => {
    const provisional = provisionalServerConfig(config({ default_hs_url: "https://synapse" }))!;
    const checked: ValidatedServerConfig = { ...provisional, hsName: "checked" };

    afterEach(() => {
        setPendingServerConfigCheck(undefined);
        SdkConfig.reset();
    });

    it("puts the checked configuration back over a config taken before the check finished", async () => {
        setPendingServerConfigCheck(Promise.resolve(checked));
        await serverConfigChecked();

        SdkConfig.put({ validated_server_config: provisional });
        applyCheckedServerConfig();
        expect(SdkConfig.get("validated_server_config")).toEqual(checked);
    });

    it("leaves the config alone while checking, or when the check failed", async () => {
        SdkConfig.put({ validated_server_config: provisional });
        const check = Promise.withResolvers<ValidatedServerConfig | undefined>();
        setPendingServerConfigCheck(check.promise);
        applyCheckedServerConfig();
        expect(SdkConfig.get("validated_server_config")).toEqual(provisional);

        check.resolve(undefined);
        await serverConfigChecked();
        applyCheckedServerConfig();
        expect(SdkConfig.get("validated_server_config")).toEqual(provisional);
    });
});
