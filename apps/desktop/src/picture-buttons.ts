import type { WindowButton } from "./window-buttons.js";

/** What startup has done: shown the window, made the tray icon if there is one, and shown the page. */
type Stage = "window" | "tray" | "page";

/** Closing goes to the tray if there is one, and a window that changes its size no longer looks like its picture. */
const NEEDED: Record<WindowButton, Stage> = { minimize: "window", close: "tray", maximize: "page" };

/**
 * Carries out clicks on the window's buttons in the launcher's picture of the last screen, under which the window may
 * not be there yet. Only the last one counts.
 */
export class PictureButtons {
    private pressed?: WindowButton;
    private readonly reached = new Set<Stage>();

    /**
     * @param actions - What each button does to the window.
     * @param uncover - Takes the picture away.
     */
    public constructor(
        private readonly actions: Record<WindowButton, () => void>,
        private readonly uncover: () => void,
    ) {}

    /** Whether the window must not come up, because the person closed or minimized its picture. */
    public get keepHidden(): boolean {
        return this.pressed === "close" || this.pressed === "minimize";
    }

    public press(button: WindowButton): void {
        this.pressed = button;
        // The person sees at once that it worked.
        if (this.keepHidden) this.uncover();
        this.update();
    }

    /** Startup got this far. */
    public reach(stage: Stage): void {
        this.reached.add(stage);
        this.update();
    }

    private update(): void {
        const button = this.pressed;
        if (!button || !this.reached.has(NEEDED[button])) return;
        this.pressed = undefined;
        this.actions[button]();
    }
}
