// @vitest-environment happy-dom

import React from "react";
import { act, render, screen } from "test-utils-rtl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeferredComposer, noteComposerHeight, placeholderHeight } from "./DeferredComposer";
import { composerKeyBuffer } from "../../performance/ComposerKeyBuffer";

describe("DeferredComposer", () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
        composerKeyBuffer.reset();
    });

    afterEach(() => {
        vi.useRealTimers();
        composerKeyBuffer.reset();
    });

    it("holds the composer's place, then draws it a task after the next frame", () => {
        noteComposerHeight("!a:server", 73);
        const { container } = render(
            <DeferredComposer roomId="!a:server">
                <div data-testid="composer" />
            </DeferredComposer>,
        );
        expect(screen.queryByTestId("composer")).toBeNull();
        const placeholder = container.querySelector<HTMLElement>(".mx_DeferredComposer_placeholder");
        expect(placeholder?.style.height).toBe("73px");
        expect(placeholder?.getAttribute("aria-hidden")).toBe("true");
        // Keys are kept for the room while its composer is still to come.
        expect(composerKeyBuffer.awaiting).toBe(true);

        // The frame callback only queues the task: the composer is not drawn in the frame itself.
        act(() => {
            vi.advanceTimersToNextFrame();
        });
        expect(screen.queryByTestId("composer")).toBeNull();
        act(() => {
            vi.advanceTimersByTime(1);
        });
        expect(screen.getByTestId("composer")).toBeTruthy();
        expect(container.querySelector(".mx_DeferredComposer_placeholder")).toBeNull();
        expect(composerKeyBuffer.awaiting).toBe(false);
    });

    it("draws the composer after a while without frames, as in a hidden window", () => {
        render(
            <DeferredComposer roomId="!a:server">
                <div data-testid="composer" />
            </DeferredComposer>,
        );
        act(() => {
            vi.advanceTimersByTime(250);
        });
        expect(screen.getByTestId("composer")).toBeTruthy();
    });

    it("stops keeping keys for the room when it goes away before its composer is drawn", () => {
        const { unmount } = render(
            <DeferredComposer roomId="!a:server">
                <div data-testid="composer" />
            </DeferredComposer>,
        );
        expect(composerKeyBuffer.capture("x")).toBe(true);
        unmount();
        expect(composerKeyBuffer.awaiting).toBe(false);
        // What was typed waits for the room's next composer.
        expect(composerKeyBuffer.take("!a:server")).toBe("x");
        // Nothing scheduled is left to draw a composer into a view that is gone.
        expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps the height seen last per room, falling back to the last one seen anywhere", () => {
        noteComposerHeight("!b:server", 60);
        noteComposerHeight("!c:server", 90);
        expect(placeholderHeight("!b:server")).toBe(60);
        expect(placeholderHeight("!unknown:server")).toBe(90);
        // A composer with no size, such as in a hidden view, is not remembered.
        noteComposerHeight("!b:server", 0);
        expect(placeholderHeight("!b:server")).toBe(60);
    });
});
