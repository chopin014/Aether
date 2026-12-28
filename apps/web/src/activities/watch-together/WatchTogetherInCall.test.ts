// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import { CallEvent, type ElementCall } from "../../models/Call";
import { WatchTogetherInCall } from "./WatchTogetherInCall";

vi.mock("../../models/Call", () => ({ CallEvent: { SoundboardTransport: "soundboard_transport" } }));

const VIDEO = "https://youtu.be/dQw4w9WgXcQ";

describe("WatchTogetherInCall", () => {
    let call: TypedEventEmitter<string, Record<string, () => void>> & { soundboardTransport: unknown };
    let watch: WatchTogetherInCall;
    const player = { showLink: vi.fn().mockResolvedValue(true) };

    beforeEach(() => {
        call = Object.assign(new TypedEventEmitter<string, Record<string, () => void>>(), { soundboardTransport: {} });
        watch = new WatchTogetherInCall();
    });
    afterEach(() => {
        delete window.electron;
    });

    it("has nothing to offer outside of a call", async () => {
        expect(watch.linkFor(VIDEO)).toBeUndefined();
        await expect(watch.show(VIDEO)).resolves.toBe(false);
    });

    it("shows a link in the call one is in", async () => {
        watch.addPlayer(call as unknown as ElementCall, player);
        expect(watch.linkFor(VIDEO)).toBe(VIDEO);
        expect(watch.linkFor("https://example.org/")).toBeUndefined();
        await expect(watch.show(VIDEO)).resolves.toBe(true);
        expect(player.showLink).toHaveBeenCalledWith(VIDEO);

        watch.removePlayer(call as unknown as ElementCall);
        expect(watch.linkFor(VIDEO)).toBeUndefined();
        expect(call.listenerCount(CallEvent.SoundboardTransport)).toBe(0);
    });

    it("offers other sites only in the app that can open them", () => {
        watch.addPlayer(call as unknown as ElementCall, player);
        expect(watch.linkFor("https://kick.com/xqc")).toBeUndefined();
        window.electron = { siteView: {} } as unknown as typeof window.electron;
        expect(watch.linkFor("https://kick.com/xqc")).toBe("https://kick.com/xqc");
    });

    it("says when the others in the call can be reached, and when not any more", () => {
        const listener = vi.fn();
        const stop = watch.subscribe(listener);
        call.soundboardTransport = null;
        watch.addPlayer(call as unknown as ElementCall, player);
        expect(watch.linkFor(VIDEO)).toBeUndefined();

        listener.mockClear();
        call.soundboardTransport = {};
        call.emit(CallEvent.SoundboardTransport);
        expect(listener).toHaveBeenCalledOnce();
        expect(watch.linkFor(VIDEO)).toBe(VIDEO);

        stop();
        call.emit(CallEvent.SoundboardTransport);
        expect(listener).toHaveBeenCalledOnce();
    });
});
