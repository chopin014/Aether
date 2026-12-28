// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { YOUTUBE_EMBED_ORIGIN } from "./YouTubeEmbedPlayer";
import { PLAYLIST_RESOLVE_TIMEOUT_MS, PlaylistResolveError, resolveYouTubePlaylist } from "./YouTubePlaylistResolver";

const LIST = "PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI";

describe("resolveYouTubePlaylist", () => {
    let posted: Record<string, unknown>[];

    /** The hidden embed, once the resolver has put it in the page. */
    const frame = (): HTMLIFrameElement | null => document.querySelector("iframe");

    /** Lets the embed's page finish loading, recording what the resolver posts to it. */
    function loadFrame(): HTMLIFrameElement {
        const iframe = frame()!;
        vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation((message: unknown) => {
            posted.push(JSON.parse(message as string));
        });
        iframe.dispatchEvent(new Event("load"));
        return iframe;
    }

    function fromEmbed(iframe: HTMLIFrameElement, data: unknown, origin = YOUTUBE_EMBED_ORIGIN): void {
        window.dispatchEvent(
            new MessageEvent("message", { data: JSON.stringify(data), origin, source: iframe.contentWindow }),
        );
    }

    beforeEach(() => {
        vi.useFakeTimers();
        posted = [];
    });

    afterEach(() => {
        document.body.replaceChildren();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it("loads the playlist in a hidden, muted embed and returns the video IDs it lists", async () => {
        const result = resolveYouTubePlaylist(LIST);
        const iframe = loadFrame();
        const url = new URL(iframe.src);
        expect(url.origin + url.pathname).toBe("https://www.youtube.com/embed/videoseries");
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
            list: LIST,
            enablejsapi: "1",
            autoplay: "0",
            mute: "1",
        });
        expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
        expect(iframe.closest("[aria-hidden=true]")).not.toBeNull();

        vi.advanceTimersByTime(600);
        expect(posted.filter((m) => m.event === "listening").length).toBeGreaterThanOrEqual(3);

        // Another frame, or a page pretending to be YouTube, is not listened to.
        window.dispatchEvent(
            new MessageEvent("message", {
                data: JSON.stringify({ event: "initialDelivery", info: { playlist: ["aaaaaaaaaaa"] } }),
                origin: YOUTUBE_EMBED_ORIGIN,
                source: window,
            }),
        );
        fromEmbed(iframe, { event: "initialDelivery", info: { playlist: ["bbbbbbbbbbb"] } }, "https://evil.example");

        fromEmbed(iframe, {
            event: "initialDelivery",
            info: { playlist: ["fOT0BUpITw8", "not an id", 42, "NFvDHYMzj9U"], playlistId: LIST },
        });
        await expect(result).resolves.toEqual(["fOT0BUpITw8", "NFvDHYMzj9U"]);
        expect(frame()).toBeNull();

        // The handshake stops with the embed gone.
        const count = posted.length;
        vi.advanceTimersByTime(1000);
        expect(posted.length).toBe(count);
    });

    it("reports a private, removed or unknown playlist", async () => {
        const result = resolveYouTubePlaylist("PLnonexistent");
        const iframe = loadFrame();
        fromEmbed(iframe, { event: "initialDelivery", info: { playlistId: null } });
        fromEmbed(iframe, { event: "onReady" });
        fromEmbed(iframe, { event: "onError", info: 150 });
        await expect(result).rejects.toEqual(new PlaylistResolveError("not_found"));
        expect(frame()).toBeNull();
    });

    it("gives up on a playlist the embed is ready for but never lists", async () => {
        const result = resolveYouTubePlaylist("UUBR8-60-B28hp2BmDPdntcQ");
        const iframe = loadFrame();
        fromEmbed(iframe, { event: "initialDelivery", info: { playlistId: null } });
        fromEmbed(iframe, { event: "onReady" });
        const settled = vi.fn();
        result.catch(settled);
        await vi.advanceTimersByTimeAsync(1000);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1000);
        await expect(result).rejects.toEqual(new PlaylistResolveError("not_found"));
    });

    it("takes a list that arrives just after the embed is ready", async () => {
        const result = resolveYouTubePlaylist(LIST);
        const iframe = loadFrame();
        fromEmbed(iframe, { event: "onReady" });
        await vi.advanceTimersByTimeAsync(500);
        fromEmbed(iframe, { event: "infoDelivery", info: { playlist: ["fOT0BUpITw8"] } });
        await expect(result).resolves.toEqual(["fOT0BUpITw8"]);
    });

    it("times out when YouTube never answers", async () => {
        const result = resolveYouTubePlaylist(LIST);
        loadFrame();
        const settled = result.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(PLAYLIST_RESOLVE_TIMEOUT_MS);
        expect(await settled).toEqual(new PlaylistResolveError("timeout"));
        expect(frame()).toBeNull();
    });

    it("stops when aborted, and does not start when already aborted", async () => {
        const abort = new AbortController();
        const result = resolveYouTubePlaylist(LIST, { signal: abort.signal });
        expect(frame()).not.toBeNull();
        abort.abort(new Error("cancelled"));
        await expect(result).rejects.toThrow("cancelled");
        expect(frame()).toBeNull();

        await expect(resolveYouTubePlaylist(LIST, { signal: abort.signal })).rejects.toThrow("cancelled");
        expect(frame()).toBeNull();
    });
});
