import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@test-utils";

import { MockViewModel } from "../../core/viewmodel";
import {
    StreamPipView,
    streamPipSize,
    type StreamPipVideoAttachment,
    type StreamPipViewActions,
    type StreamPipViewSnapshot,
} from "./StreamPipView";

function makeVm(overrides: Partial<StreamPipViewSnapshot> = {}) {
    const actions: StreamPipViewActions = {
        stopWatching: vi.fn(),
        returnToCall: vi.fn(),
        setVolume: vi.fn(),
        toggleMuted: vi.fn(),
        onStartMoving: vi.fn(),
        onResize: vi.fn(),
    };
    return Object.assign(
        new MockViewModel<StreamPipViewSnapshot>({
            streamerName: "Bob",
            initialLetter: "B",
            channelName: "General Voice",
            video: null,
            hasVolumeControl: true,
            volumePercent: 80,
            muted: false,
            ...overrides,
        }),
        actions,
    );
}

/** A stream of a given shape, played from a canvas. */
function canvasStream(width: number, height: number): StreamPipVideoAttachment & { stream: MediaStream } {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#336";
    context.fillRect(0, 0, width, height);
    const stream = canvas.captureStream(5);
    return {
        stream,
        attach: vi.fn((element: HTMLVideoElement) => {
            element.srcObject = stream;
            // Draw again so the stream has a frame to show once attached.
            context.fillRect(0, 0, width, height);
        }),
        detach: vi.fn((element: HTMLVideoElement) => {
            element.srcObject = null;
        }),
    };
}

describe("streamPipSize", () => {
    it("keeps the long side and follows the stream's shape within limits", () => {
        expect(streamPipSize(16 / 9)).toEqual({ width: 400, height: 225 });
        expect(streamPipSize(4 / 3)).toEqual({ width: 400, height: 300 });
        expect(streamPipSize(9 / 16)).toEqual({ width: 225, height: 400 });
        // Odd shapes are kept from becoming a sliver.
        expect(streamPipSize(10)).toEqual({ width: 400, height: 171 });
        expect(streamPipSize(0.1)).toEqual({ width: 225, height: 400 });
        expect(streamPipSize(Number.NaN)).toEqual({ width: 400, height: 400 });
    });
});

describe("StreamPipView", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("says whose stream it is and where, while waiting for its picture", () => {
        const vm = makeVm();
        render(<StreamPipView vm={vm} />);
        expect(screen.getByRole("region", { name: "Bob's Stream" })).toBeInTheDocument();
        expect(screen.getByText("Bob")).toBeInTheDocument();
        expect(screen.getByText("General Voice")).toBeInTheDocument();
        expect(screen.getByText("LIVE")).toBeInTheDocument();
        expect(screen.getByText("Waiting for the stream…")).toBeInTheDocument();
        expect(screen.queryByTestId("stream-pip-video")).toBeNull();
    });

    it("stops watching, goes back to the call and sets the stream's sound", () => {
        const vm = makeVm();
        render(<StreamPipView vm={vm} />);

        fireEvent.click(screen.getByRole("button", { name: "Stop Watching" }));
        expect(vm.stopWatching).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole("button", { name: "Return to call" }));
        expect(vm.returnToCall).toHaveBeenCalledOnce();
        fireEvent.click(screen.getByRole("button", { name: "Mute Bob's stream audio" }));
        expect(vm.toggleMuted).toHaveBeenCalledOnce();
        const slider = screen.getByTestId("stream-pip-volume");
        expect(slider).toHaveValue("80");
        fireEvent.change(slider, { target: { value: "150" } });
        expect(vm.setVolume).toHaveBeenCalledWith(150);
    });

    it("shows a muted stream at no volume, offering to unmute it", () => {
        render(<StreamPipView vm={makeVm({ muted: true })} />);
        expect(screen.getByRole("button", { name: "Unmute Bob's stream audio" })).toBeInTheDocument();
        expect(screen.getByTestId("stream-pip-volume")).toHaveValue("0");
    });

    it("has no volume for a stream without sound", () => {
        render(<StreamPipView vm={makeVm({ hasVolumeControl: false })} />);
        expect(screen.queryByTestId("stream-pip-volume")).toBeNull();
        expect(screen.queryByTestId("stream-pip-mute")).toBeNull();
    });

    it("drags from the window, but never from a press on one of its buttons", () => {
        const vm = makeVm();
        render(<StreamPipView vm={vm} />);
        fireEvent.mouseDown(screen.getByRole("button", { name: "Stop Watching" }));
        fireEvent.mouseDown(screen.getByTestId("stream-pip-volume"));
        expect(vm.onStartMoving).not.toHaveBeenCalled();
        fireEvent.mouseDown(screen.getByTestId("stream-pip"));
        expect(vm.onStartMoving).toHaveBeenCalledOnce();
    });

    it("plays the stream, takes its shape and is placed again, and lets the stream go", async () => {
        const tall = canvasStream(300, 600);
        const vm = makeVm({ video: tall });
        const { unmount } = render(<StreamPipView vm={vm} />);
        const video = screen.getByTestId("stream-pip-video") as HTMLVideoElement;
        expect(tall.attach).toHaveBeenCalledWith(video);

        // A landscape window until the stream's shape is known, then one shaped like it.
        const pip = screen.getByTestId("stream-pip");
        await waitFor(() => expect(pip.style.width).toBe("225px"));
        expect(pip.style.height).toBe("400px");
        await waitFor(() => expect(vm.onResize).toHaveBeenCalledTimes(2));

        unmount();
        expect(tall.detach).toHaveBeenCalledWith(video);
        for (const track of tall.stream.getTracks()) track.stop();
    });

    it("goes fullscreen and back", async () => {
        const vm = makeVm();
        render(<StreamPipView vm={vm} />);
        const pip = screen.getByTestId("stream-pip");
        const request = vi.spyOn(pip, "requestFullscreen").mockImplementation(async () => {
            vi.spyOn(document, "fullscreenElement", "get").mockReturnValue(pip);
            document.dispatchEvent(new Event("fullscreenchange"));
        });
        fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
        expect(request).toHaveBeenCalledOnce();
        await waitFor(() => expect(pip).toHaveAttribute("data-fullscreen", "true"));

        const exit = vi.spyOn(document, "exitFullscreen").mockImplementation(async () => {
            vi.spyOn(document, "fullscreenElement", "get").mockReturnValue(null);
            document.dispatchEvent(new Event("fullscreenchange"));
        });
        fireEvent.click(screen.getByRole("button", { name: "Exit Fullscreen" }));
        expect(exit).toHaveBeenCalledOnce();
        await waitFor(() => expect(pip).not.toHaveAttribute("data-fullscreen"));
    });

    it("pops the stream out into a window of its own where the app can", async () => {
        vi.spyOn(document, "pictureInPictureEnabled", "get").mockReturnValue(true);
        const request = vi
            .spyOn(HTMLVideoElement.prototype, "requestPictureInPicture")
            .mockResolvedValue({} as PictureInPictureWindow);
        const video = { attach: vi.fn(), detach: vi.fn() };
        render(<StreamPipView vm={makeVm({ video })} />);
        fireEvent.click(screen.getByRole("button", { name: "Pop Out Stream" }));
        await waitFor(() => expect(request).toHaveBeenCalledOnce());
    });
});
