/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import path from "node:path";
import { app, type BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, shell } from "electron";

import type { DirectShareFile } from "shared-types";

import { DirectShareStore } from "./direct-share-store.js";

/** How often hashing progress is sent to the page. */
const PROGRESS_INTERVAL_MS = 100;

/**
 * Gives the app window access to the files people share directly with each other (see {@link DirectShareStore}).
 * Only the app's own page may use it, and it can only share files the user dropped or picked: their paths come from
 * the preload script, which takes them from real File objects.
 *
 * @param getWindow - The app window, if it is open.
 * @returns The store, so the app can tell whether anything is still being shared before quitting.
 */
export function setupDirectShare(getWindow: () => BrowserWindow | null): DirectShareStore {
    const store = new DirectShareStore(path.join(app.getPath("userData"), "direct-share.json"), () =>
        app.getPath("downloads"),
    );

    const fromApp = (event: IpcMainInvokeEvent): boolean => {
        const window = getWindow();
        return !!window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
    };
    const handle = <A extends unknown[], R>(
        channel: string,
        handler: (event: IpcMainInvokeEvent, ...args: A) => Promise<R> | R,
    ): void => {
        ipcMain.handle(channel, async (event, ...args) => {
            if (!fromApp(event)) throw new Error("direct-share:unknown not allowed");
            return handler(event, ...(args as A));
        });
    };

    handle("aether:direct-share-add", async (_event, paths: unknown) => {
        if (!Array.isArray(paths)) return [];
        return Promise.all(
            paths.map((at) =>
                typeof at === "string" && path.isAbsolute(at) ? store.addPath(at) : Promise.resolve(null),
            ),
        );
    });
    handle("aether:direct-share-classify", async (_event, paths: unknown) => {
        if (!Array.isArray(paths)) return [];
        return Promise.all(
            paths.map((at) =>
                typeof at === "string" && path.isAbsolute(at) ? DirectShareStore.classify(at) : Promise.resolve(null),
            ),
        );
    });
    handle("aether:direct-share-pick-folder", async () => {
        const window = getWindow();
        const options: Electron.OpenDialogOptions = { properties: ["openDirectory"] };
        const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
        if (result.canceled || result.filePaths.length === 0) return null;
        return store.addPath(result.filePaths[0]);
    });
    handle("aether:direct-share-hash", async (event, id: unknown, pieceSize: number) => {
        let last = 0;
        return store.hash(id, pieceSize, (done) => {
            const now = Date.now();
            if (now - last < PROGRESS_INTERVAL_MS) return;
            last = now;
            if (!event.sender.isDestroyed()) event.sender.send("aether:direct-share-hash-progress", id, done);
        });
    });
    handle("aether:direct-share-read", (_event, id: unknown, offset: number, length: number) =>
        store.read(id, offset, length),
    );
    handle(
        "aether:direct-share-create-download",
        (_event, name: string, kind: "file" | "folder", files: DirectShareFile[]) =>
            store.createDownload(name, kind, files),
    );
    handle("aether:direct-share-write", (_event, id: unknown, offset: number, data: Uint8Array) =>
        store.write(id, offset, data),
    );
    handle("aether:direct-share-verify", (_event, id: unknown, pieceSize: number, hashes: Uint8Array) =>
        store.verify(id, pieceSize, hashes),
    );
    handle("aether:direct-share-finish", (_event, id: unknown) => store.finish(id));
    handle("aether:direct-share-set-state", (_event, id: unknown, state: string) => store.setState(id, state));
    handle("aether:direct-share-list", () => store.list());
    handle("aether:direct-share-remove", (_event, id: unknown) => store.remove(id));
    handle("aether:direct-share-show", async (_event, id: unknown) => {
        shell.showItemInFolder(await store.pathOf(id));
    });
    handle("aether:direct-share-open", async (_event, id: unknown) => {
        const error = await shell.openPath(await store.pathOf(id));
        if (error) throw new Error(`direct-share:io ${error}`);
    });
    handle("aether:direct-share-free-space", () => store.freeSpace());

    return store;
}
