import { logger } from "matrix-js-sdk/src/logger";

/** A part of the first screen of someone signed in that is drawn on its own. */
export type FirstScreenPart = "chats" | "room" | "members";

/**
 * How long the first screen of someone signed in waits for its parts, from when it starts showing, before it counts
 * as shown with what it has. A part that never comes, such as an open room with no messages, does not hold it up.
 */
export const FIRST_SCREEN_PARTS_TIMEOUT_MS = 1500;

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
        FirstScreen.internalInstance ??= new FirstScreen(() => window.electron?.appContentShown?.());
        return FirstScreen.internalInstance;
    }

    private told = false;
    private waitingFor?: Set<FirstScreenPart>;
    private drawn = new Set<FirstScreenPart>();
    private readonly loading = new Set<FirstScreenPart>();
    private timer?: ReturnType<typeof setTimeout>;

    /**
     * @param tell - Tells the host. Called at most once.
     * @param timeoutMs - See {@link FIRST_SCREEN_PARTS_TIMEOUT_MS}.
     */
    public constructor(
        private readonly tell: () => void,
        private readonly timeoutMs = FIRST_SCREEN_PARTS_TIMEOUT_MS,
    ) {}

    /** Whether the host was told. */
    public get shown(): boolean {
        return this.told;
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
        this.afterPaint();
    }

    /** Tell the host once the screen as it is now has reached the display: after the next frame is drawn. */
    private afterPaint(): void {
        if (this.told) return;
        this.told = true;
        clearTimeout(this.timer);
        // The callback of the next animation frame runs before that frame is drawn; a task queued from it runs after.
        requestAnimationFrame(() => setTimeout(() => this.tell(), 0));
    }
}
