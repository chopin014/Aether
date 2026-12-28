// Reading AETHER_EXTERNAL_SYNAPSE, checked on its own: no page or homeserver is needed.
import { expect, test } from "@playwright/test";

import { parseExternalSynapse } from "../../plugins/homeserver/externalSynapse";

test.describe("AETHER_EXTERNAL_SYNAPSE", () => {
    test("is unused when unset or empty", () => {
        expect(parseExternalSynapse(undefined)).toBeUndefined();
        expect(parseExternalSynapse("")).toBeUndefined();
    });

    test("names the server's base URL and its registration shared secret", () => {
        expect(parseExternalSynapse("http://localhost:8448|s3cr|et")).toEqual({
            baseUrl: "http://localhost:8448",
            registrationSharedSecret: "s3cr|et",
        });
        expect(parseExternalSynapse("http://127.0.0.1:8448/|secret")?.baseUrl).toBe("http://127.0.0.1:8448");
    });

    test("fails rather than fall back to containers when it cannot be used", () => {
        for (const value of ["http://localhost:8448", "http://localhost:8448|", "localhost:8448|secret", "|secret"]) {
            expect(() => parseExternalSynapse(value), value).toThrow("AETHER_EXTERNAL_SYNAPSE must be");
        }
    });
});
