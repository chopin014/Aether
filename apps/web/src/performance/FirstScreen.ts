import { logger } from "matrix-js-sdk/src/logger";

import UIStore from "../stores/UIStore";
import { insertTypedText } from "./insertTypedText";

/** A part of the first screen of someone signed in that is drawn on its own. */
export type FirstScreenPart = "chats" | "room" | "members";

/**
 * How long the first screen of someone signed in waits for its parts, from when it starts showing, before it counts
 * as shown with what it has. A part that never comes, such as an open room with no messages, does not hold it up.
 */
export const FIRST_SCREEN_PARTS_TIMEOUT_MS = 1500;

/**
 * How long the screen then waits for the pictures in view. The ones that were seen before are on this device and take a
 * few frames; the others are not waited for much longer than that.
 */
export const FIRST_SCREEN_IMAGES_TIMEOUT_MS = 300;

/**
 * How long the screen then waits for a room that was clicked on before the app was there. It is opening in place of the
 * one that was drawn. One whose messages are on this device takes a few frames.
 */
export const FIRST_SCREEN_OPENED_ROOM_TIMEOUT_MS = 300;

/** The pictures in view that have not loaded yet. */
function loadingImages(): HTMLImageElement[] {
    return [...document.querySelectorAll("img")].filter((image) => {
        if (image.complete) return false;
        const { top, bottom, left, right } = image.getBoundingClientRect();
        return bottom > 0 && right > 0 && top < UIStore.instance.windowHeight && left < UIStore.instance.windowWidth;
    });
}

/**
 * Tells the desktop host when the app's first screen is drawn, so it can show its window with that screen in it
 * rather than an empty window and then a loading screen. The host shows the window anyway after a while, so this is
 * only about when.
 *
 * The first screen is the first one that is not a loading screen: the welcome or sign-in page, an error, or for
 * someone signed in, the chats and the open room as the last session saved them.
 */
export class FirstScreen {
    private static internalInstance?: FirstScreen;

    public static get instance(): FirstScreen {
        FirstScreen.internalInstance ??= new FirstScreen(
            () => window.electron?.appContentShown?.(insertTypedText),
            undefined,
            () => window.electron?.appReady?.(insertTypedText) ?? false,
        );
        return FirstScreen.internalInstance;
    }

    private told = false;
    private painting = false;
    private caughtUp = false;
    private waitingForImages = false;
    private waitingFor?: Set<FirstScreenPart>;
    private drawn = new Set<FirstScreenPart>();
    private readonly loading = new Set<FirstScreenPart>();
    private timer?: ReturnType<typeof setTimeout>;

    /**
     * @param tell - Tells the host. Called at most once.
     * @param timeoutMs - See {@link FIRST_SCREEN_PARTS_TIMEOUT_MS}.
     * @param catchUp - Carries out what someone did before the screen was drawn. Called once, before `tell`. Returns
     *     whether that opens another room, which the screen then waits for.
     */
    public constructor(
        private readonly tell: () => void,
        private readonly timeoutMs = FIRST_SCREEN_PARTS_TIMEOUT_MS,
        private readonly catchUp = (): boolean => false,
    ) {}

    /** Whether the host was told, or is about to be with the screen as it is. */
    public get shown(): boolean {
        return this.told || this.painting;
    }

    /** A screen with nothing more to wait for is showing, such as the sign-in page or an error. */
    public screenShown(): void {
        this.afterPaint();
    }

    /**
     * The first screen of someone signed in is showing, and is drawn once each of `parts` is.
     * @param parts - The parts to wait for, such as the open room when there is one.
     */
    public signedInScreenShowing(parts: Iterable<FirstScreenPart>): void {
        if (this.told || this.waitingFor) return;
        this.waitingFor = new Set(parts);
        this.timer = setTimeout(() => {
            const missing = [...[...this.waitingFor!].filter((part) => !this.drawn.has(part)), ...this.loading];
            logger.info(`First screen shown without ${missing.join(", ")}`);
            this.afterPaint();
        }, this.timeoutMs);
        this.check();
    }

    /** A part of the screen of someone signed in is drawn. */
    public partDrawn(part: FirstScreenPart): void {
        this.drawn.add(part);
        this.check();
    }

    /**
     * A part that is on the first screen for some people only is loading. The screen waits for it until the returned
     * function is called, when the part is drawn or gone. Without effect once the screen is shown.
     */
    public partLoading(part: FirstScreenPart): () => void {
        this.loading.add(part);
        return () => {
            this.loading.delete(part);
            this.check();
        };
    }

    private check(): void {
        if (!this.waitingFor || this.loading.size > 0 || [...this.waitingFor].some((part) => !this.drawn.has(part)))
            return;
        if (this.told || this.waitingForImages) return;
        this.waitingForImages = true;
        this.afterImages(performance.now() + FIRST_SCREEN_IMAGES_TIMEOUT_MS);
    }

    /** Count the screen as drawn once the pictures in view are there, so that none of them pops in. */
    private afterImages(until: number): void {
        // In the next frame, as the parts add their pictures in the one they are drawn in.
        requestAnimationFrame(() => {
            if (this.told || this.painting) return;
            if (performance.now() < until && loadingImages().length > 0) this.afterImages(until);
            else this.afterPaint();
        });
    }

    /** Tell the host once the screen as it is now has reached the display: after the next frame is drawn. */
    private afterPaint(): void {
        if (this.told || this.painting) return;
        this.painting = true;
        clearTimeout(this.timer);
        // The callback of the next animation frame runs before that frame is drawn; a task queued from it runs after.
        requestAnimationFrame(() => setTimeout(() => this.painted(), 0));
    }

    private painted(): void {
        this.painting = false;
        const first = !this.caughtUp;
        this.caughtUp = true;
        if (first && this.catchUp()) {
            this.waitForOpenedRoom();
            return;
        }
        this.told = true;
        this.tell();
    }

    private waitForOpenedRoom(): void {
        this.waitingFor = new Set(["room"]);
        this.drawn.clear();
        this.waitingForImages = false;
        this.timer = setTimeout(() => this.afterPaint(), FIRST_SCREEN_OPENED_ROOM_TIMEOUT_MS);
    }
}
