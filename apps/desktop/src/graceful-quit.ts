import { app, ipcMain, type BrowserWindow, type Event, type IpcMainEvent } from "electron";

/**
 * Allow the renderer to publish call leaves before destroying its network connections.
 *
 * @param getWindow - the main window, if it still exists
 * @param discardHungRenderer - stops the renderer if it is frozen, returning whether it did, so quitting neither waits
 *     for a page that cannot answer nor for the frozen page to unload
 * @param beforeClosing - last work that needs the window, done while the renderer gets ready
 */
export function setupGracefulQuit(
    getWindow: () => BrowserWindow | null,
    discardHungRenderer: () => boolean = (): boolean => false,
    beforeClosing: (window: BrowserWindow) => Promise<void> = async (): Promise<void> => {},
): { isWaiting: () => boolean } {
    let ready = false;
    let waiting = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastWork: Promise<void> = Promise.resolve();

    const finish = (): void => {
        if (!waiting) return;
        waiting = false;
        ready = true;
        clearTimeout(timer);
        ipcMain.off("quit-ready", onReady);
        app.quit();
    };
    const onReady = (event: IpcMainEvent): void => {
        const window = getWindow();
        if (window && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame) {
            void lastWork.then(finish);
        }
    };
    app.on("before-quit", (event: Event) => {
        if (ready) return;
        const window = getWindow();
        if (
            !window ||
            window.isDestroyed() ||
            window.webContents.isDestroyed() ||
            window.webContents.isCrashed() ||
            discardHungRenderer()
        ) {
            ready = true;
            return;
        }
        event.preventDefault();
        if (waiting) return;
        waiting = true;
        lastWork = beforeClosing(window).catch((e) => console.warn("Could not finish before closing", e));
        ipcMain.on("quit-ready", onReady);
        // A crashed, offline or older renderer must never prevent the user from quitting.
        timer = setTimeout(finish, 5_000);
        window.webContents.send("before-quit");
    });
    return { isWaiting: () => waiting };
}
