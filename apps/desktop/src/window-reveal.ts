/**
 * How long after the window's first paint it is shown even if the app has not said it is ready, so a page that never
 * says so (an error page, a crash, an app from before this signal) still shows.
 */
export const REVEAL_FALLBACK_MS = 4000;

/**
 * Decides when the main window is first shown at startup, so that the first frame someone sees is the app with its
 * content rather than an empty window or a loading screen.
 *
 * The window is shown once secret storage is ready, Chromium has painted the page (`ready-to-show`), and the app has
 * said its first screen is drawn. If the app does not say so within {@link REVEAL_FALLBACK_MS} of the first paint, or
 * the page fails, the window is shown anyway. Storage is always waited for: while it is not ready, the host may still
 * ask the person something about it, or relaunch.
 */
export class WindowReveal {
    private storageReady = false;
    private painted = false;
    private contentShown = false;
    private forced = false;
    private done = false;
    private fallbackTimer?: ReturnType<typeof setTimeout>;

    /**
     * @param reveal - Shows the window. Called at most once.
     * @param fallbackMs - How long after the first paint to wait for the app before showing the window anyway.
     */
    public constructor(
        private readonly reveal: () => void,
        private readonly fallbackMs = REVEAL_FALLBACK_MS,
    ) {}

    /** Secret storage is ready and startup goes on. */
    public storageIsReady(): void {
        this.storageReady = true;
        this.update();
    }

    /** Chromium painted the page for the first time (`ready-to-show`). */
    public pagePainted(): void {
        if (this.painted || this.done) return;
        this.painted = true;
        this.fallbackTimer = setTimeout(() => this.showAnyway(), this.fallbackMs);
        this.update();
    }

    /** The app drew its first screen with what it has to show. */
    public appContentShown(): void {
        this.contentShown = true;
        this.update();
    }

    /** Show the window as soon as storage is ready, such as when the page failed to load or crashed. */
    public showAnyway(): void {
        this.forced = true;
        this.update();
    }

    /** Never show the window from here, such as when the host relaunches or the window closed. */
    public cancel(): void {
        this.done = true;
        this.clearTimer();
    }

    private update(): void {
        if (this.done || !this.storageReady) return;
        if (!this.forced && !(this.painted && this.contentShown)) return;
        this.done = true;
        this.clearTimer();
        this.reveal();
    }

    private clearTimer(): void {
        clearTimeout(this.fallbackTimer);
        this.fallbackTimer = undefined;
    }
}
