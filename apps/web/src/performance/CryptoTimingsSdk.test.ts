import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as RustSdkCryptoJs from "@matrix-org/matrix-sdk-crypto-wasm";
import { createClient, TypedEventEmitter } from "matrix-js-sdk/src/matrix";
// Test the actual patched SDK code rather than an application mock.
// oxlint-disable-next-line no-restricted-imports
import { FetchHttpApi } from "matrix-js-sdk/src/http-api/fetch";
// oxlint-disable-next-line no-restricted-imports
import { Method } from "matrix-js-sdk/src/http-api/method";
// oxlint-disable-next-line no-restricted-imports
import { timeOlmMachineCalls } from "matrix-js-sdk/src/rust-crypto/olm-machine-timing";

type TimingsWindow = typeof globalThis & { aetherRoomSwitchMarks?: boolean };

function setTimings(on: boolean): void {
    if (on) (globalThis as TimingsWindow).aetherRoomSwitchMarks = true;
    else delete (globalThis as TimingsWindow).aetherRoomSwitchMarks;
}

function measures(prefix: string): PerformanceMeasure[] {
    return performance
        .getEntriesByType("measure")
        .filter((entry): entry is PerformanceMeasure => entry.name.startsWith(prefix));
}

/** Stands in for the WebAssembly class: methods live on the prototype and read the instance through `this`. */
class FakeMachine {
    public calls: string[] = [];
    public constructor(private readonly id: string) {}

    public trackedUsers(): string {
        this.calls.push("trackedUsers");
        return this.id;
    }

    public async outgoingRequests(): Promise<string[]> {
        this.calls.push("outgoingRequests");
        return [this.id];
    }

    public async decryptRoomEvent(): Promise<never> {
        throw new Error("no key");
    }

    public encryptRoomEvent(): never {
        throw new Error("no session");
    }

    public registerRoomKeyUpdatedCallback(): void {}

    public free(): void {}
}

function timedFake(): FakeMachine {
    const machine = new FakeMachine("machine");
    timeOlmMachineCalls(machine as unknown as RustSdkCryptoJs.OlmMachine);
    return machine;
}

describe("crypto call timings", () => {
    beforeEach(() => performance.clearMeasures());
    afterEach(() => {
        setTimings(false);
        performance.clearMeasures();
    });

    it("records each call to the machine when the page asked for timings", async () => {
        setTimings(true);
        const machine = timedFake();

        expect(machine.trackedUsers()).toBe("machine");
        await expect(machine.outgoingRequests()).resolves.toEqual(["machine"]);

        expect(machine.calls).toEqual(["trackedUsers", "outgoingRequests"]);
        expect(measures("aether:crypto:").map((entry) => entry.name)).toEqual([
            "aether:crypto:trackedUsers",
            "aether:crypto:outgoingRequests",
        ]);
        for (const entry of measures("aether:crypto:")) {
            expect(entry.detail.sync).toBeGreaterThanOrEqual(0);
            expect(entry.detail.failed).toBeUndefined();
        }
    });

    it("records failed calls and still passes the failure on", async () => {
        setTimings(true);
        const machine = timedFake();

        await expect(machine.decryptRoomEvent()).rejects.toThrow("no key");
        expect(() => machine.encryptRoomEvent()).toThrow("no session");

        expect(measures("aether:crypto:").map((entry) => [entry.name, entry.detail.failed])).toEqual([
            ["aether:crypto:decryptRoomEvent", true],
            ["aether:crypto:encryptRoomEvent", true],
        ]);
    });

    it("leaves callback registration and freeing untimed", () => {
        setTimings(true);
        const machine = timedFake();

        expect(Object.hasOwn(machine, "registerRoomKeyUpdatedCallback")).toBe(false);
        expect(Object.hasOwn(machine, "free")).toBe(false);
        expect(Object.hasOwn(machine, "trackedUsers")).toBe(true);
    });

    it("leaves the machine untouched and records nothing when timings are off", async () => {
        const machine = timedFake();

        expect(Object.getOwnPropertyNames(machine).sort()).toEqual(["calls", "id"]);
        machine.trackedUsers();
        await machine.outgoingRequests();
        expect(measures("aether:crypto:")).toEqual([]);
    });

    it("times a real Olm machine without breaking its bindings", async () => {
        setTimings(true);
        await RustSdkCryptoJs.initAsync();
        const machine = await RustSdkCryptoJs.OlmMachine.initialize(
            new RustSdkCryptoJs.UserId("@alice:example.com"),
            new RustSdkCryptoJs.DeviceId("DEVICE"),
        );
        try {
            timeOlmMachineCalls(machine);

            const requests = await machine.outgoingRequests();
            expect(requests.length).toBeGreaterThan(0);
            await machine.updateTrackedUsers([new RustSdkCryptoJs.UserId("@bob:example.com")]);

            expect(measures("aether:crypto:").map((entry) => entry.name)).toEqual([
                "aether:crypto:outgoingRequests",
                "aether:crypto:updateTrackedUsers",
            ]);
        } finally {
            machine.close();
        }
    });
});

describe("sliding sync JSON parse timings", () => {
    const body = { pos: "1", lists: {}, rooms: { "!a:example.com": { name: "ä" } } };

    function api(fetchFn: typeof fetch): FetchHttpApi<{ baseUrl: string; prefix: string; fetchFn: typeof fetch }> {
        return new FetchHttpApi(new TypedEventEmitter(), {
            baseUrl: "http://example.com",
            prefix: "/_matrix/client/v3",
            fetchFn,
            onlyData: true,
        });
    }

    function respond(): { fetchFn: typeof fetch; response: Response } {
        const response = new Response(JSON.stringify(body), { status: 200 });
        return { fetchFn: vi.fn().mockResolvedValue(response) as unknown as typeof fetch, response };
    }

    beforeEach(() => performance.clearMeasures());
    afterEach(() => {
        setTimings(false);
        performance.clearMeasures();
        vi.restoreAllMocks();
    });

    it("records the parse of a response asked to be timed", async () => {
        setTimings(true);
        const { fetchFn } = respond();

        const result = await api(fetchFn).requestOtherUrl(Method.Post, "http://example.com/sync", undefined, {
            measureJsonParseAs: "aether:sync:json-parse",
        });

        expect(result).toEqual(body);
        const [entry, ...rest] = measures("aether:sync:");
        expect(rest).toEqual([]);
        expect(entry.name).toBe("aether:sync:json-parse");
        expect(entry.detail.chars).toBe(JSON.stringify(body).length);
    });

    it("parses as before and records nothing when timings are off", async () => {
        const { fetchFn, response } = respond();
        const json = vi.spyOn(response, "json");

        const result = await api(fetchFn).requestOtherUrl(Method.Post, "http://example.com/sync", undefined, {
            measureJsonParseAs: "aether:sync:json-parse",
        });

        expect(result).toEqual(body);
        expect(json).toHaveBeenCalled();
        expect(measures("aether:sync:")).toEqual([]);
    });

    it("records nothing for requests not asked to be timed", async () => {
        setTimings(true);
        const { fetchFn } = respond();

        await api(fetchFn).requestOtherUrl(Method.Get, "http://example.com/other");

        expect(measures("aether:sync:")).toEqual([]);
    });

    it("asks for the parse of each sliding sync response to be timed", async () => {
        const client = createClient({
            baseUrl: "http://example.com",
            userId: "@alice:example.com",
            accessToken: "token",
        });
        const request = vi.spyOn(client.http, "authedRequest").mockResolvedValue({ pos: "1" });

        await client.slidingSync({ lists: {} });

        expect(request.mock.calls[0][4]).toMatchObject({ measureJsonParseAs: "aether:sync:json-parse" });
    });
});
