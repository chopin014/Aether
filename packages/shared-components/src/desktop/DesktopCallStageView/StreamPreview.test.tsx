import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@test-utils";

import { STREAM_PREVIEW_FRAME_TIMEOUT_MS, STREAM_PREVIEW_REFRESH_MS, StreamPreview } from "./StreamPreview";

describe("StreamPreview", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("keeps a small still of the stream and lets the stream go", async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 960;
        canvas.height = 540;
        const context = canvas.getContext("2d")!;
        const stream = canvas.captureStream(10);
        // Keep drawing so the stream has frames to present.
        const draw = setInterval(() => {
            context.fillStyle = "#c33";
            context.fillRect(0, 0, 960, 540);
        }, 50);
        const attachment = {
            attach: vi.fn((element: HTMLVideoElement) => {
                element.srcObject = stream;
            }),
            detach: vi.fn((element: HTMLVideoElement) => {
                element.srcObject = null;
            }),
        };
        try {
            const { unmount } = render(<StreamPreview attachment={attachment} testId="still" />);
            const still = screen.getByTestId("still") as HTMLCanvasElement;
            expect(attachment.attach).toHaveBeenCalledOnce();

            await waitFor(() => expect(still.parentElement).toHaveAttribute("data-taken", "true"), { timeout: 4000 });
            expect(still.width).toBe(480);
            expect(still.height).toBe(270);
            // The stream is attached only while the still is taken.
            expect(attachment.detach).toHaveBeenCalledOnce();

            unmount();
            expect(attachment.detach).toHaveBeenCalledOnce();
        } finally {
            clearInterval(draw);
            for (const track of stream.getTracks()) track.stop();
        }
    });

    it("gives up on a stream with no picture, and tries again later", () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const attachment = { attach: vi.fn(), detach: vi.fn() };
        const { unmount } = render(<StreamPreview attachment={attachment} testId="still" />);
        expect(attachment.attach).toHaveBeenCalledOnce();

        act(() => {
            vi.advanceTimersByTime(STREAM_PREVIEW_FRAME_TIMEOUT_MS);
        });
        expect(attachment.detach).toHaveBeenCalledOnce();
        expect(screen.getByTestId("still").parentElement).not.toHaveAttribute("data-taken");

        act(() => {
            vi.advanceTimersByTime(STREAM_PREVIEW_REFRESH_MS);
        });
        expect(attachment.attach).toHaveBeenCalledTimes(2);

        // Going away while taking a still lets the stream go, and takes no more.
        unmount();
        expect(attachment.detach).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(STREAM_PREVIEW_FRAME_TIMEOUT_MS + STREAM_PREVIEW_REFRESH_MS);
        expect(attachment.attach).toHaveBeenCalledTimes(2);
    });
});
