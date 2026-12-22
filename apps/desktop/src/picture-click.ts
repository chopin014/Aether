/** Someone who clicked longer ago than this has likely given up on it, so the app should not do it out of nowhere. */
const MAX_AGE_MS = 5000;

/**
 * Carries out a click on a picture of the last screen (see LastScreen and Launcher) once the app itself is there.
 * What was clicked is at the same place then: the app's first screen looks like the picture.
 *
 * Of several clicks while the app starts only the last counts, as it does when someone changes their mind, or clicks
 * again because nothing happened.
 */
export class PictureClick {
    private waiting?: { x: number; y: number; at: number };
    private click?: (x: number, y: number) => void;

    /** Someone clicked at this place of the picture, in pixels of the screen from its corner. */
    public clicked(x: number, y: number): void {
        if (this.click) this.click(x, y);
        else this.waiting = { x, y, at: Date.now() };
    }

    /**
     * The app shows its first screen.
     * @param click - Clicks at a place in the page.
     */
    public appReady(click: (x: number, y: number) => void): void {
        if (this.click) return;
        this.click = click;
        const { waiting } = this;
        this.waiting = undefined;
        if (waiting && Date.now() - waiting.at <= MAX_AGE_MS) click(waiting.x, waiting.y);
    }
}
