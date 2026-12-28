// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LinkPreviewCache } from "./LinkPreviewCache";

const HOUR = 60 * 60 * 1000;
const URL_A = "https://example.org/a";
const preview = { title: "A" };

describe("LinkPreviewCache", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        localStorage.clear();
    });
    afterEach(() => vi.useRealTimers());

    const restarted = (): LinkPreviewCache => {
        vi.runOnlyPendingTimers();
        return new LinkPreviewCache();
    };

    it("remembers previews the next time the app runs", () => {
        const cache = new LinkPreviewCache();
        expect(cache.get(URL_A)).toBeUndefined();
        cache.set(URL_A, preview, true);
        expect(cache.get(URL_A)).toEqual({ preview, stale: false });
        expect(restarted().get(URL_A)).toEqual({ preview, stale: false });
    });

    it("never writes links from encrypted conversations to disk", () => {
        const cache = new LinkPreviewCache();
        cache.set("https://example.org/public", preview, true);
        cache.set(URL_A, preview, false);
        expect(cache.get(URL_A)).toBeDefined();
        expect(restarted().get(URL_A)).toBeUndefined();
        expect(JSON.stringify({ ...localStorage })).not.toContain(URL_A);
    });

    it("does not store pictures that are only here", () => {
        const cache = new LinkPreviewCache();
        cache.set(URL_A, { ...preview, image: { blob: new Blob(), width: 1, height: 1 } }, true);
        expect(restarted().get(URL_A)).toBeUndefined();
    });

    it("says when a preview is old, and forgets sooner that there was none", () => {
        const cache = new LinkPreviewCache();
        cache.set(URL_A, preview, false);
        cache.set("https://example.org/none", null, false);
        expect(cache.get("https://example.org/none")).toEqual({ preview: null, stale: false });
        vi.advanceTimersByTime(7 * HOUR);
        expect(cache.get("https://example.org/none")).toBeUndefined();
        vi.advanceTimersByTime(6 * HOUR);
        expect(cache.get(URL_A)).toEqual({ preview, stale: true });
    });

    it("forgets the ones used longest ago", () => {
        const cache = new LinkPreviewCache();
        cache.set(URL_A, preview, false);
        for (let i = 0; i < 499; i++) cache.set(`https://example.org/${i}`, preview, false);
        cache.get(URL_A);
        cache.set("https://example.org/last", preview, false);
        expect(cache.get(URL_A)).toBeDefined();
        expect(cache.get("https://example.org/0")).toBeUndefined();
    });

    it("works without what was saved", () => {
        localStorage.setItem("aether_link_previews", "{broken");
        const cache = new LinkPreviewCache();
        expect(cache.get(URL_A)).toBeUndefined();
        vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
            throw new Error("Full");
        });
        cache.set(URL_A, preview, true);
        vi.runOnlyPendingTimers();
        expect(cache.get(URL_A)).toBeDefined();
    });

    it("forgets everything", () => {
        const cache = new LinkPreviewCache();
        cache.set(URL_A, preview, true);
        vi.runOnlyPendingTimers();
        // This one is about to be written.
        cache.set(URL_A, preview, true);
        cache.fromModules.set(URL_A, preview);
        cache.clear();
        vi.runOnlyPendingTimers();
        expect(cache.fromModules.size).toBe(0);
        expect(cache.get(URL_A)).toBeUndefined();
        expect(new LinkPreviewCache().get(URL_A)).toBeUndefined();
    });
});
