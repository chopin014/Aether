import { afterEach, describe, expect, it } from "vitest";

import { type IConfigOptions } from "../IConfigOptions";
import { provisionalServerConfig, serverConfigChecked, setPendingServerConfigCheck } from "./ServerConfigCheck";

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
        const check = Promise.withResolvers<void>();
        setPendingServerConfigCheck(check.promise);
        let done = false;
        const waiting = serverConfigChecked().then(() => (done = true));
        await Promise.resolve();
        expect(done).toBe(false);

        check.reject(new Error("offline"));
        await expect(waiting).resolves.toBe(true);
    });
});
