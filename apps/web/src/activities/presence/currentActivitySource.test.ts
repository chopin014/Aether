/*
Copyright 2026 Aether contributors

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { afterEach, describe, expect, it, vi } from "vitest";

import { getActivitySource, getStreamRequests, stopActivitySource } from "./currentActivitySource";
import { InMemoryActivitySource } from "./InMemoryActivitySource";

const { peg, settings, sources, requests } = vi.hoisted(() => ({
    peg: { get: vi.fn() },
    settings: {
        getValue: vi.fn(() => true),
        watchSetting: vi.fn((_name: string, _room: null, cb: () => void) => {
            settings.onChange = cb;
            return "watcher";
        }),
        onChange: undefined as (() => void) | undefined,
    },
    sources: [] as { client: unknown; start: () => void; stop: () => Promise<void> }[],
    requests: [] as { start: () => void; stop: () => void }[],
}));

vi.mock("../../MatrixClientPeg", () => ({ MatrixClientPeg: peg }));
vi.mock("../../settings/SettingsStore", () => ({ default: settings }));
vi.mock("../../contexts/SDKContextClass", () => ({ SDKContextClass: { instance: {} } }));
vi.mock("../MatrixActivitySource", () => ({
    MatrixActivitySource: class {
        public client: unknown;
        public start = vi.fn();
        public stop = vi.fn(async () => {});
        public constructor(opts: { client: unknown }) {
            this.client = opts.client;
            sources.push(this);
        }
    },
}));

vi.mock("../../stores/CallStore", () => ({ CallStore: { instance: {} } }));
vi.mock("../streaming/streamRequestToast", () => ({
    showStreamRequestToast: vi.fn(),
    hideStreamRequestToast: vi.fn(),
}));
vi.mock("../streaming/StreamRequests", () => ({
    StreamRequests: class {
        public start = vi.fn();
        public stop = vi.fn();
        public constructor() {
            requests.push(this);
        }
    },
}));

describe("currentActivitySource", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("stops the session's source when the client stops, and does not start it again", async () => {
        vi.stubGlobal("window", globalThis);
        const client = { getUserId: () => "@me:example.org" };
        peg.get.mockReturnValue(client);
        expect(getActivitySource()).toBe(sources[0]);
        expect(sources[0].start).toHaveBeenCalledTimes(1);
        // Stream requests run with the source.
        expect(getStreamRequests()).toBe(requests[0]);
        expect(requests[0].start).toHaveBeenCalledTimes(1);

        await stopActivitySource();
        expect(sources[0].stop).toHaveBeenCalledTimes(1);
        expect(requests[0].stop).toHaveBeenCalledTimes(1);
        // The activities setting changing later must not wake the stopped session.
        settings.onChange?.();
        expect(sources[0].start).toHaveBeenCalledTimes(1);
        expect(requests[0].start).toHaveBeenCalledTimes(1);

        // Signed out: the screens get an empty source, not the old session's.
        peg.get.mockReturnValue(null);
        expect(getActivitySource()).toBeInstanceOf(InMemoryActivitySource);

        // Signed in again with the same client object: a fresh source.
        peg.get.mockReturnValue(client);
        expect(getActivitySource()).toBe(sources[1]);
        expect(sources[1].start).toHaveBeenCalledTimes(1);
        expect(getStreamRequests()).toBe(requests[1]);
        expect(requests[1].start).toHaveBeenCalledTimes(1);
    });

    it("stops stream requests when the activities feature is turned off", async () => {
        vi.stubGlobal("window", globalThis);
        peg.get.mockReturnValue({ getUserId: () => "@other:example.org" });
        getActivitySource();
        const current = requests[requests.length - 1];
        settings.getValue.mockReturnValue(false);
        settings.onChange?.();
        expect(current.stop).toHaveBeenCalled();
        settings.getValue.mockReturnValue(true);
        await stopActivitySource();
    });
});
