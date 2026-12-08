import { describe, expect, it, vi } from "vitest";
import type { RemotePlayPadApi } from "shared-types";

import { DesktopPadSink } from "./DesktopPadSink";

function fakeApi(): RemotePlayPadApi {
    return {
        status: vi.fn(),
        open: vi.fn(),
        apply: vi.fn(),
        close: vi.fn(),
        renew: vi.fn(),
        onEvent: vi.fn(),
        installDriver: vi.fn(),
        confirmControl: vi.fn(),
        openDesk: vi.fn(),
        applyDesk: vi.fn(),
        closeDesk: vi.fn(),
    };
}

describe("DesktopPadSink", () => {
    it("passes the controller type to the desktop app", () => {
        const api = fakeApi();
        new DesktopPadSink(api).open(2, "dualshock4");
        expect(api.open).toHaveBeenCalledExactlyOnceWith(2, expect.any(Number), "dualshock4");
    });

    it("knows which open a seat's controller came from", () => {
        const api = fakeApi();
        const sink = new DesktopPadSink(api);
        sink.open(2);
        const first = vi.mocked(api.open).mock.calls[0][1];
        expect(sink.isCurrent(2, first)).toBe(true);
        sink.close(2);
        expect(sink.isCurrent(2, first)).toBe(false);
        sink.open(2);
        const second = vi.mocked(api.open).mock.calls[1][1];
        expect(second).not.toBe(first);
        expect(sink.isCurrent(2, first)).toBe(false);
        expect(sink.isCurrent(2, second)).toBe(true);
    });

    it("never names an open of a later hosting session like one of an earlier session", () => {
        const earlierApi = fakeApi();
        new DesktopPadSink(earlierApi).open(2);
        const laterApi = fakeApi();
        const later = new DesktopPadSink(laterApi);
        later.open(2);
        // A failure answering the earlier session's open arrives late.
        expect(later.isCurrent(2, vi.mocked(earlierApi.open).mock.calls[0][1])).toBe(false);
    });
});
