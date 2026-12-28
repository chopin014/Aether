// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { PeerLink } from "./PeerLink";

/** A connection that finds what the test says it finds. */
class FakeConnection extends EventTarget {
    public static last: FakeConnection;
    public iceGatheringState = "gathering";
    public localDescription = { sdp: "offer" };

    public constructor() {
        super();
        FakeConnection.last = this;
    }

    public createDataChannel = (): object => ({ close: () => {} });
    public createOffer = async (): Promise<object> => ({});
    public setLocalDescription = async (): Promise<void> => {};
    public close = (): void => {};

    public find(type: string): void {
        this.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: { type } }));
    }
}

describe("PeerLink", () => {
    let done: Mock<(sdp: string) => void>;

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.stubGlobal("RTCPeerConnection", FakeConnection);
        done = vi.fn();
        void new PeerLink([]).createOffer().then(done);
        await vi.advanceTimersByTimeAsync(0);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it("sends its offer soon after it knows its public address, though a server never answers", async () => {
        FakeConnection.last.find("host");
        await vi.advanceTimersByTimeAsync(400);
        FakeConnection.last.find("srflx");
        await vi.advanceTimersByTimeAsync(200);
        // Another one, a little later, is still taken along.
        FakeConnection.last.find("srflx");
        await vi.advanceTimersByTimeAsync(200);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(100);
        expect(done).toHaveBeenCalledExactlyOnceWith("offer");
    });

    it("gives its public address time to be found", async () => {
        FakeConnection.last.find("host");
        await vi.advanceTimersByTimeAsync(2_400);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
        expect(done).toHaveBeenCalledOnce();
    });

    it("waits for every address when asked to, as after a connection that could not be opened", async () => {
        const thorough = vi.fn();
        void new PeerLink([]).createOffer(true).then(thorough);
        await vi.advanceTimersByTimeAsync(0);
        FakeConnection.last.find("srflx");
        await vi.advanceTimersByTimeAsync(2_400);
        expect(thorough).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
        expect(thorough).toHaveBeenCalledOnce();
    });

    it("sends its offer at once when everything is found", async () => {
        FakeConnection.last.iceGatheringState = "complete";
        FakeConnection.last.dispatchEvent(new Event("icegatheringstatechange"));
        await vi.advanceTimersByTimeAsync(0);
        expect(done).toHaveBeenCalledOnce();
    });
});
