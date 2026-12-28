import type { WebContents, WebFrameMain } from "electron";

/** X's player for the video of a post, as link previews open it. */
const PLAYER = "https://platform.twitter.com/embed/Tweet.html?";

/**
 * Starts the video once its player has made it, which is a moment after the page loaded. Someone who paused it by then
 * is left alone, as it is only started once.
 */
const START = `(async () => {
    for (let tries = 0; tries < 100; tries++) {
        const video = document.querySelector("video");
        if (video) return video.play();
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
})()`;

type FrameFromId = (processId: number, routingId: number) => WebFrameMain | undefined;

/**
 * Starts X's player by itself. It is only opened by pressing play on a preview, and unlike other players it has no way
 * to ask for that, so it would have to be pressed twice. Should this fail, its own button is still there.
 */
export function startXPlayers(contents: Pick<WebContents, "on">, frameFromId: FrameFromId): void {
    contents.on("did-frame-finish-load", (_event, isMainFrame, processId, routingId) => {
        if (isMainFrame) return;
        const frame = frameFromId(processId, routingId);
        if (!frame?.url.startsWith(PLAYER)) return;
        // It may be closed, or refuse, in the meantime.
        frame.executeJavaScript(START, true).catch(() => {});
    });
}
