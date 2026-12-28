// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type IServerVersions, type MatrixClient } from "matrix-js-sdk/src/matrix";

import { keepServerVersions, lastServerVersions } from "./lastServerVersions";

const client = { baseUrl: "https://example.org" } as MatrixClient;
const otherClient = { baseUrl: "https://example.com" } as MatrixClient;
const answer: IServerVersions = { versions: ["v1.11"], unstable_features: { "org.example.feature": true } };

describe("lastServerVersions", () => {
    beforeEach(() => localStorage.clear());
    afterEach(() => vi.restoreAllMocks());

    it("gives back what the homeserver answered, and only for that homeserver", () => {
        expect(lastServerVersions(client)).toBeUndefined();
        keepServerVersions(client, answer);
        expect(lastServerVersions(client)).toEqual(answer);
        expect(lastServerVersions(otherClient)).toBeUndefined();
    });

    it("keeps no answer that names no versions", () => {
        keepServerVersions(client, answer);
        keepServerVersions(client, {} as IServerVersions);
        keepServerVersions(client, undefined as unknown as IServerVersions);
        expect(lastServerVersions(client)).toEqual(answer);
    });

    it.each(["{", "null", "{}", '{"versions":"v1.11"}'])("ignores a saved answer it cannot use: %s", (saved) => {
        keepServerVersions(client, answer);
        localStorage.setItem(localStorage.key(0)!, saved);
        expect(lastServerVersions(client)).toBeUndefined();
    });

    it("drops the old answer when the new one cannot be kept", () => {
        keepServerVersions(client, answer);
        vi.spyOn(localStorage, "setItem").mockImplementation(() => {
            throw new Error("full");
        });
        keepServerVersions(client, { ...answer, versions: ["v1.12"] });
        expect(lastServerVersions(client)).toBeUndefined();
    });
});
