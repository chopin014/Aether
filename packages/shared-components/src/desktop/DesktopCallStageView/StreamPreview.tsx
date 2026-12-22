import React, { type JSX, useEffect, useRef, useState } from "react";

import styles from "./DesktopCallStageView.module.css";

/** How often the preview of a stream the user does not watch is taken again. */
export const STREAM_PREVIEW_REFRESH_MS = 15_000;
/** How long a preview waits for a frame before giving up until the next refresh. */
export const STREAM_PREVIEW_FRAME_TIMEOUT_MS = 5_000;
/** The width the still is kept at: enough for a tile, small enough to cost nothing. */
const STILL_WIDTH = 480;

/** Attaches a video track without owning or stopping the underlying capture. */
interface StreamPreviewAttachment {
    attach(element: HTMLVideoElement): void;
    detach(element: HTMLVideoElement): void;
}

/** Props for {@link StreamPreview}. */
export interface StreamPreviewProps {
    /** The stream to take stills of. */
    readonly attachment: StreamPreviewAttachment;
    /** Identifies the still in tests. */
    readonly testId: string;
}

/**
 * A still of a stream the user does not watch, taken again every {@link STREAM_PREVIEW_REFRESH_MS}, as Discord previews
 * a stream before it is watched. The stream is only attached while a still is taken: the call engine stops receiving a
 * stream that is attached nowhere, so an unwatched stream costs no bandwidth in between.
 */
export function StreamPreview({ attachment, testId }: StreamPreviewProps): JSX.Element {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [taken, setTaken] = useState(false);

    useEffect(() => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas) return;
        // Not every browser can say when a frame is presented; those that cannot say when there is data.
        const framesKnown = typeof (video as Partial<HTMLVideoElement>).requestVideoFrameCallback === "function";
        let attached = false;
        let refresh: ReturnType<typeof setTimeout> | undefined;
        let giveUp: ReturnType<typeof setTimeout> | undefined;
        let frameRequest: number | undefined;

        const release = (): void => {
            clearTimeout(giveUp);
            if (frameRequest !== undefined) video.cancelVideoFrameCallback(frameRequest);
            frameRequest = undefined;
            video.removeEventListener("loadeddata", onFrame);
            if (attached) attachment.detach(video);
            attached = false;
        };
        const take = (): void => {
            attachment.attach(video);
            attached = true;
            // A presented frame is the earliest moment there is a picture to keep.
            if (framesKnown) frameRequest = video.requestVideoFrameCallback(onFrame);
            else video.addEventListener("loadeddata", onFrame, { once: true });
            giveUp = setTimeout(scheduleNext, STREAM_PREVIEW_FRAME_TIMEOUT_MS);
        };
        const scheduleNext = (): void => {
            release();
            refresh = setTimeout(take, STREAM_PREVIEW_REFRESH_MS);
        };
        const onFrame = (): void => {
            const { videoWidth, videoHeight } = video;
            if (videoWidth > 0 && videoHeight > 0) {
                const scale = Math.min(1, STILL_WIDTH / videoWidth);
                canvas.width = Math.round(videoWidth * scale);
                canvas.height = Math.round(videoHeight * scale);
                canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
                setTaken(true);
            }
            scheduleNext();
        };

        take();
        return () => {
            clearTimeout(refresh);
            release();
        };
    }, [attachment]);

    return (
        <div className={styles.streamPreview} data-taken={taken || undefined} aria-hidden="true">
            {/* Shown while a still is taken, so that the call engine counts it as seen and sends the stream. */}
            <video ref={videoRef} className={styles.streamPreviewVideo} autoPlay playsInline muted />
            <canvas ref={canvasRef} className={styles.streamPreviewStill} data-testid={testId} />
        </div>
    );
}
