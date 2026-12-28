// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "test-utils-rtl";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";

import SettingsStore from "../settings/SettingsStore";
import { devicePreviews } from "./devicePreview";
import { homeserverHasPreviews, useMissingPreviewPolicy } from "./missingPreviewPolicy";

vi.mock("./devicePreview", () => ({ devicePreviews: vi.fn() }));

const client = (capabilities?: object): MatrixClient =>
    ({ getCachedCapabilities: () => capabilities }) as unknown as MatrixClient;

describe("homeserverHasPreviews", () => {
    it("goes by what the homeserver says, under both names", () => {
        expect(homeserverHasPreviews(client())).toBe(true);
        expect(homeserverHasPreviews(client({ "m.preview_url": { enabled: false } }))).toBe(false);
        expect(homeserverHasPreviews(client({ "io.element.msc4452.preview_url": { enabled: false } }))).toBe(false);
        expect(homeserverHasPreviews(client({ "m.preview_url": { enabled: true } }))).toBe(true);
    });
});

describe("useMissingPreviewPolicy", () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        // setting, encrypted, homeserver, device, expected
        ["never", false, true, true, "homeserver"],
        ["ask", false, false, true, "never"],
        ["ask", true, true, true, "ask"],
        ["ask", true, true, false, "ask"],
        ["ask", true, false, false, "never"],
        ["device", true, true, true, "device"],
        ["device", true, true, false, "ask"],
        ["server", true, true, true, "homeserver"],
        ["server", true, false, true, "never"],
        ["never", true, true, true, "never"],
    ])("%s, encrypted %s, homeserver %s, device %s: %s", (setting, encrypted, homeserver, device, expected) => {
        vi.spyOn(SettingsStore, "getValue").mockReturnValue(setting);
        vi.mocked(devicePreviews).mockReturnValue(device ? vi.fn() : undefined);
        const mxClient = client({ "m.preview_url": { enabled: homeserver } });
        const policy = (visible: boolean): string =>
            renderHook(() => useMissingPreviewPolicy(mxClient, "!room:example.org", encrypted, visible)).result.current;
        expect(policy(true)).toBe(expected);
        expect(policy(false)).toBe("never");
    });
});
