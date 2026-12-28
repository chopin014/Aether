import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    forgetHomeserverOrigin,
    type HomeserverOriginStore,
    rememberHomeserverOrigin,
    warmHomeserverConnection,
} from "./homeserver-preconnect.js";

class FakeStore implements HomeserverOriginStore {
    public value: string | undefined;
    public set = vi.fn((_key: "homeserverOrigin", value: string) => {
        this.value = value;
    });
    public get(): string | undefined {
        return this.value;
    }
    public delete(): void {
        this.value = undefined;
    }
}

const CLIENT_URL = new URL("https://matrix.example.org/_matrix/client/v3/sync?timeout=30000");

describe("homeserver preconnect", () => {
    let store: FakeStore;

    beforeEach(() => {
        store = new FakeStore();
        forgetHomeserverOrigin(store);
    });

    describe("rememberHomeserverOrigin", () => {
        it("saves the origin of a request made with an access token", () => {
            rememberHomeserverOrigin(store, CLIENT_URL, ["authorization", "content-type"]);
            expect(store.value).toBe("https://matrix.example.org");
        });

        it("writes the store only when the origin changes", () => {
            rememberHomeserverOrigin(store, CLIENT_URL, ["authorization"]);
            rememberHomeserverOrigin(store, new URL("https://matrix.example.org/_matrix/client/v3/x"), [
                "authorization",
            ]);
            expect(store.set).toHaveBeenCalledTimes(1);

            rememberHomeserverOrigin(store, new URL("https://other.example.net/_matrix/client/v3/sync"), [
                "authorization",
            ]);
            expect(store.set).toHaveBeenCalledTimes(2);
            expect(store.value).toBe("https://other.example.net");
        });

        it("ignores requests made before signing in", () => {
            rememberHomeserverOrigin(store, new URL("https://matrix.example.org/_matrix/client/v3/login"), []);
            expect(store.value).toBeUndefined();
        });

        it("ignores servers other than the homeserver", () => {
            rememberHomeserverOrigin(store, new URL("https://id.example.org/_matrix/identity/v2/account"), [
                "authorization",
            ]);
            expect(store.value).toBeUndefined();
        });

        it("ignores plain HTTP to another machine", () => {
            rememberHomeserverOrigin(store, new URL("http://matrix.example.org/_matrix/client/v3/sync"), [
                "authorization",
            ]);
            expect(store.value).toBeUndefined();
        });

        it("saves the origin again after a logout cleared it", () => {
            rememberHomeserverOrigin(store, CLIENT_URL, ["authorization"]);
            forgetHomeserverOrigin(store);
            expect(store.value).toBeUndefined();

            rememberHomeserverOrigin(store, CLIENT_URL, ["authorization"]);
            expect(store.value).toBe("https://matrix.example.org");
        });
    });

    describe("warmHomeserverConnection", () => {
        let fetch: ReturnType<typeof vi.fn>;

        beforeEach(() => {
            fetch = vi.fn(async () => new Response("{}"));
        });

        afterEach(() => {
            vi.restoreAllMocks();
        });

        it("connects to the saved homeserver with a request that sends no credentials", () => {
            store.value = "https://matrix.example.org";
            warmHomeserverConnection(store, { fetch } as never);

            expect(fetch).toHaveBeenCalledExactlyOnceWith(
                "https://matrix.example.org/_matrix/client/versions",
                expect.objectContaining({ credentials: "omit" }),
            );
            const [, init] = fetch.mock.calls[0]!;
            expect(init.headers).toBeUndefined();
            expect(init.signal).toBeInstanceOf(AbortSignal);
        });

        it("does not follow a redirect to another address", () => {
            store.value = "https://matrix.example.org";
            warmHomeserverConnection(store, { fetch } as never);

            const [, init] = fetch.mock.calls[0]!;
            expect(init.redirect).toBe("error");
        });

        it("does nothing when nobody is signed in", () => {
            warmHomeserverConnection(store, { fetch } as never);
            expect(fetch).not.toHaveBeenCalled();
        });

        it.each([
            "not a url",
            "https://matrix.example.org/path",
            "https://user:pass@matrix.example.org",
            "http://matrix.example.org",
            "file:///etc",
        ])("ignores a saved value of %s", (saved) => {
            store.value = saved;
            warmHomeserverConnection(store, { fetch } as never);
            expect(fetch).not.toHaveBeenCalled();
        });

        it("allows a homeserver on this machine", () => {
            store.value = "http://localhost:8008";
            warmHomeserverConnection(store, { fetch } as never);
            expect(fetch).toHaveBeenCalledWith("http://localhost:8008/_matrix/client/versions", expect.anything());
        });

        it("swallows a failed connection", async () => {
            store.value = "https://matrix.example.org";
            fetch.mockRejectedValue(new Error("net::ERR_INTERNET_DISCONNECTED"));
            warmHomeserverConnection(store, { fetch } as never);
            await expect(fetch.mock.results[0]!.value).rejects.toThrow();
        });

        it("does not save the same origin again once the app uses it", () => {
            store.value = "https://matrix.example.org";
            warmHomeserverConnection(store, { fetch } as never);
            rememberHomeserverOrigin(store, CLIENT_URL, ["authorization"]);
            expect(store.set).not.toHaveBeenCalled();
        });
    });
});
