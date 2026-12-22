import { YOUTUBE_EMBED_ORIGIN } from "./YouTubeEmbedPlayer";

/** Why a playlist's videos could not be listed. */
export type PlaylistResolveFailure = "not_found" | "timeout";

/** Thrown by {@link resolveYouTubePlaylist} when YouTube does not list the playlist's videos. */
export class PlaylistResolveError extends Error {
    public constructor(public readonly reason: PlaylistResolveFailure) {
        super(reason);
    }
}

/** How long YouTube gets to list a playlist before giving up. */
export const PLAYLIST_RESOLVE_TIMEOUT_MS = 15000;
/** How often to repeat the handshake until the embed answers; it ignores messages sent before its script runs. */
const HANDSHAKE_INTERVAL_MS = 250;
/**
 * How long to wait for the list after the embed says it is ready. The list normally arrives first; a playlist the
 * embed cannot show, such as a channel's uploads, never sends one and reports no error either.
 */
const READY_GRACE_MS = 2000;

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * Lists the video IDs of a public YouTube playlist, in order, without an API key or any service besides YouTube.
 *
 * It loads the playlist in YouTube's own embedded player, hidden and muted, and reads the list the embed reports
 * through the same `postMessage` interface the shared YouTube player uses, which is where YouTube's IFrame API
 * gets `getPlaylist()` from. The embed lists up to about 200 videos. Private, deleted and unknown playlists end
 * with {@link PlaylistResolveError} `not_found`.
 */
export function resolveYouTubePlaylist(
    list: string,
    options: { signal?: AbortSignal; win?: Window; timeoutMs?: number } = {},
): Promise<string[]> {
    const { signal, win = window, timeoutMs = PLAYLIST_RESOLVE_TIMEOUT_MS } = options;
    if (signal?.aborted) return Promise.reject(signal.reason);

    return new Promise<string[]>((resolve, reject) => {
        const doc = win.document;
        const host = doc.createElement("div");
        host.setAttribute("aria-hidden", "true");
        host.style.cssText =
            "position:fixed;left:-10000px;top:0;width:320px;height:180px;opacity:0;pointer-events:none;";
        // The rule reads this DOM call as React's createElement; the sandbox is set on the element just below.
        // oxlint-disable-next-line react/iframe-missing-sandbox
        const iframe = doc.createElement("iframe");
        iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
        iframe.referrerPolicy = "strict-origin-when-cross-origin";
        iframe.tabIndex = -1;
        iframe.title = "YouTube playlist";

        const params = new URLSearchParams({ list, enablejsapi: "1", autoplay: "0", mute: "1", controls: "0" });
        // As in the player: the embed only accepts a web origin, and the desktop host adds a Referer instead.
        if (/^https?:\/\//.test(win.location.origin)) params.set("origin", win.location.origin);
        iframe.src = `${YOUTUBE_EMBED_ORIGIN}/embed/videoseries?${params}`;

        let handshake: ReturnType<typeof setInterval> | undefined;
        let grace: ReturnType<typeof setTimeout> | undefined;
        const deadline = setTimeout(() => finish(new PlaylistResolveError("timeout")), timeoutMs);

        const post = (): void => {
            try {
                iframe.contentWindow?.postMessage(
                    JSON.stringify({ event: "listening", id: 1, channel: "widget" }),
                    YOUTUBE_EMBED_ORIGIN,
                );
            } catch {
                // The frame is still on a blank page; the handshake repeats.
            }
        };

        const onLoad = (): void => {
            clearInterval(handshake);
            post();
            handshake = setInterval(post, HANDSHAKE_INTERVAL_MS);
        };

        const onMessage = (event: MessageEvent): void => {
            if (event.source !== iframe.contentWindow || event.origin !== YOUTUBE_EMBED_ORIGIN) return;
            let data: Record<string, unknown>;
            try {
                data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
            } catch {
                return;
            }
            if (!data || typeof data !== "object") return;
            clearInterval(handshake);
            if (data.event === "onError") return finish(new PlaylistResolveError("not_found"));
            if (data.event === "onReady" && grace === undefined) {
                grace = setTimeout(() => finish(new PlaylistResolveError("not_found")), READY_GRACE_MS);
                return;
            }
            if (data.event !== "initialDelivery" && data.event !== "infoDelivery") return;
            const playlist = (data.info as Record<string, unknown> | undefined)?.playlist;
            if (!Array.isArray(playlist)) return;
            const ids = playlist.filter((id): id is string => typeof id === "string" && YOUTUBE_ID.test(id));
            if (ids.length) finish(ids);
        };

        const onAbort = (): void => finish(signal!.reason);

        function finish(result: string[] | unknown): void {
            clearTimeout(deadline);
            clearTimeout(grace);
            clearInterval(handshake);
            win.removeEventListener("message", onMessage);
            signal?.removeEventListener("abort", onAbort);
            iframe.removeEventListener("load", onLoad);
            iframe.removeAttribute("src");
            host.remove();
            if (Array.isArray(result)) resolve(result);
            else reject(result);
        }

        win.addEventListener("message", onMessage);
        signal?.addEventListener("abort", onAbort);
        iframe.addEventListener("load", onLoad);
        host.appendChild(iframe);
        doc.body.appendChild(host);
    });
}
