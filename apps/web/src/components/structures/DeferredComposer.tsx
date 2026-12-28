import React, { type JSX, type ReactNode, useLayoutEffect, useState } from "react";

import { composerKeyBuffer } from "../../performance/ComposerKeyBuffer";

/** The composer height last seen per room, in pixels, for a placeholder to take its place. */
const heights = new Map<string, number>();
/** At most this many rooms' heights are kept; the oldest goes first. */
const MAX_HEIGHTS = 200;
/** The height of the composer seen last in any room, for a room whose own is not known. */
let lastHeight: number | undefined;

/**
 * Note how tall a room's message composer is, its border box in pixels, so that while the next composer for the room
 * is still to be drawn, a placeholder can take exactly its place and the messages above do not move when it comes.
 */
export function noteComposerHeight(roomId: string, height: number): void {
    if (!(height > 0)) return;
    heights.delete(roomId);
    heights.set(roomId, height);
    if (heights.size > MAX_HEIGHTS) heights.delete(heights.keys().next().value!);
    lastHeight = height;
}

/** The height to keep for a room's composer while it is still to be drawn, if any is known. */
export function placeholderHeight(roomId: string): number | undefined {
    return heights.get(roomId) ?? lastHeight;
}

/** How long the composer waits at most, in milliseconds, should no frame come, such as in a hidden window. */
const FALLBACK_MS = 250;

interface Props {
    /** The room whose composer this is. */
    roomId: string;
    /** The composer. */
    children: ReactNode;
}

/**
 * Draws a room's message composer a task after the room's messages, rather than in the same task, so that opening a
 * room on a slow computer is two shorter tasks instead of one long one. Until then a placeholder of the composer's
 * last known size holds its place, so the messages are placed where they stay. Characters typed before the composer
 * is drawn are kept for it; see {@link composerKeyBuffer}.
 */
export function DeferredComposer({ roomId, children }: Props): JSX.Element {
    const [ready, setReady] = useState(false);

    useLayoutEffect(() => {
        if (ready) {
            // The composer is in the page: keys go to it as usual from now on.
            composerKeyBuffer.stopExpecting(roomId);
            return;
        }
        composerKeyBuffer.expect(roomId);
        // After the frame that shows the messages: a frame callback runs just before that frame is drawn, and the task
        // it queues runs after it.
        let task: ReturnType<typeof setTimeout> | undefined;
        const frame = requestAnimationFrame(() => {
            task = setTimeout(() => setReady(true), 0);
        });
        const fallback = setTimeout(() => setReady(true), FALLBACK_MS);
        return () => {
            cancelAnimationFrame(frame);
            clearTimeout(task);
            clearTimeout(fallback);
        };
    }, [ready, roomId]);

    // A view going away for good ends its room's wait; what was typed stays for the room's next composer.
    useLayoutEffect(() => () => composerKeyBuffer.stopExpecting(roomId), [roomId]);

    if (ready) return <>{children}</>;
    return (
        <div
            className="mx_MessageComposer mx_DeferredComposer_placeholder"
            style={{ height: placeholderHeight(roomId), boxSizing: "border-box" }}
            aria-hidden={true}
        />
    );
}
