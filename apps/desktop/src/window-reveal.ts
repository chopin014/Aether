import type { BrowserWindow } from "electron";

/**
 * How long after the window's first paint it is shown even if the app has not said it is ready, so a page that never
 * says so (an error page, a crash, an app from before this signal) still shows.
 */
export const REVEAL_FALLBACK_MS = 4000;

/** The same with a picture of the last screen over the page, which is better to look at than a loading screen. */
export const PICTURE_FALLBACK_MS = 10_000;

/**
 * Decides when the main window is first shown at startup, so that the first frame someone sees is the app with its
 * content rather than an empty window or a loading screen.
 *
 * The window is shown once secret storage is ready, Chromium has painted the page (`ready-to-show`), and the page has
 * something to show: a picture of the last screen (see LastScreen), or else the app's own first screen.
 *
 * Under the launcher's cover (see Launcher) nobody sees the window, so it is shown as soon as storage is ready: showing
 * it keeps the host busy for a while, which is best over before the page needs its answers.
 *
 * Once the app has said so, it takes over from the picture. If it does not within {@link REVEAL_FALLBACK_MS} of the
 * first paint, or {@link PICTURE_FALLBACK_MS} of the picture being shown, or if the page fails, the page is shown
 * anyway. Storage is always waited for: while it is not ready, the host may still ask the person something about it, or
 * relaunch.
 */
export class WindowReveal {
    private storageReady = false;
    private painted = false;
    private contentShown = false;
    private forced = false;
    private pictured = false;
    private covered = false;
    private revealed = false;
    private done = false;
    private fallbackTimer?: ReturnType<typeof setTimeout>;

    /**
     * @param reveal - Shows the window. Called at most once.
     * @param onPageShown - The page is what the window shows from now on: take the picture away, and start what waited
     *     for the app to be up. Called at most once, after reveal.
     * @param fallbackMs - How long after the first paint to wait for the app before showing the page anyway.
     * @param pictureFallbackMs - The same, after a picture is shown.
     */
    public constructor(
        private readonly reveal: () => void,
        private readonly onPageShown: () => void = () => {},
        private readonly fallbackMs = REVEAL_FALLBACK_MS,
        private readonly pictureFallbackMs = PICTURE_FALLBACK_MS,
    ) {}

    /** A picture of the last screen covers the page, so the window can be shown before the page has anything. */
    public pictureReady(): void {
        if (this.done || this.revealed) return;
        this.pictured = true;
        this.update();
    }

    /** The launcher covers the window with the picture of the last screen, so it does not matter what it shows. */
    public launcherCovers(): void {
        if (this.done || this.revealed) return;
        this.covered = true;
        this.update();
    }

    /** Secret storage is ready and startup goes on. */
    public storageIsReady(): void {
        this.storageReady = true;
        this.update();
    }

    /** Chromium painted the page for the first time (`ready-to-show`). */
    public pagePainted(): void {
        if (this.painted || this.done) return;
        this.painted = true;
        this.startFallback(this.revealed ? this.pictureFallbackMs : this.fallbackMs);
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
        const pageReady = this.forced || (this.painted && this.contentShown);
        if (!this.revealed && (pageReady || this.covered || (this.painted && this.pictured))) {
            this.revealed = true;
            if (!pageReady) this.startFallback(this.pictureFallbackMs);
            this.reveal();
        }
        if (!pageReady) return;
        this.done = true;
        this.clearTimer();
        this.onPageShown();
    }

    private startFallback(ms: number): void {
        this.clearTimer();
        this.fallbackTimer = setTimeout(() => this.showAnyway(), ms);
    }

    private clearTimer(): void {
        clearTimeout(this.fallbackTimer);
        this.fallbackTimer = undefined;
    }
}

/**
 * Shows the main window when startup reveals it, or keeps it hidden when the app was started hidden. Startup waits
 * for the app before revealing, and someone may ask to see the window meanwhile, such as by opening the app again or
 * from the tray: a window already showing was asked for, so it is never hidden here.
 * @param window - The main window.
 * @param startHidden - Whether the app was started hidden, such as when it starts with the computer.
 * @param restoreState - Restores the window's saved size and place, which can show it.
 */
export function showAtStartup(
    window: Pick<BrowserWindow, "isVisible" | "show" | "hide">,
    startHidden: boolean,
    restoreState: () => void,
): void {
    const alreadyShown = window.isVisible();
    restoreState();
    if (!startHidden) {
        console.debug("Showing main window");
        window.show();
    } else if (!alreadyShown) {
        // Restoring the window's state sometimes shows it.
        window.hide();
    }
}
