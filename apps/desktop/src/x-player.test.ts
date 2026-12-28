import { EventEmitter } from "node:events";
import type { WebContents, WebFrameMain } from "electron";
import { describe, expect, it, vi } from "vitest";

import { startXPlayers } from "./x-player.js";

const PLAYER = "https://platform.twitter.com/embed/Tweet.html?id=20&maxWidth=1920&dnt=true";

function load(url: string, isMainFrame = false): ReturnType<typeof vi.fn> {
    const contents = new EventEmitter();
    const executeJavaScript = vi.fn().mockRejectedValue(new Error("The frame is gone"));
    startXPlayers(contents as unknown as WebContents, (processId, routingId) =>
        processId === 1 && routingId === 2 ? ({ url, executeJavaScript } as unknown as WebFrameMain) : undefined,
    );
    contents.emit("did-frame-finish-load", {}, isMainFrame, 1, 3);
    contents.emit("did-frame-finish-load", {}, isMainFrame, 1, 2);
    return executeJavaScript;
}

describe("startXPlayers", () => {
    it("starts X's player once, as if it was pressed", () => {
        const run = load(PLAYER);
        expect(run).toHaveBeenCalledOnce();
        expect(run).toHaveBeenCalledWith(expect.stringContaining("video.play()"), true);
    });

    it.each([
        ["https://www.youtube-nocookie.com/embed/x", false],
        ["https://platform.twitter.com.evil.example/embed/Tweet.html?id=20", false],
        [PLAYER, true],
    ])("runs nothing in %s (main frame: %s)", (url, isMainFrame) => {
        expect(load(url, isMainFrame)).not.toHaveBeenCalled();
    });
});
