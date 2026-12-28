import { type BrowserWindow, dialog } from "electron";
import fs from "node:fs";
import path from "node:path";

/** How long a file may take to come once the app says it is next. The app has all of it by then. */
const WAIT_MS = 60_000;

/** What is left of a name whatever a browser puts in place of the characters a file system does not take. */
function plainName(name: string): string {
    return name.replace(/[^\p{L}\p{N}]/gu, "");
}

/** The same for two paths that some file systems take for one file. */
function sameFileKey(at: string): string {
    return at.normalize().toLowerCase();
}

/**
 * Where files downloaded together go. The user picks one folder for all of them, rather than answering a save dialog
 * for each. The app then says which file is next right before it downloads it, so any other download keeps its dialog.
 */
export class DownloadFolder {
    /** The folders the user picked, by the number the app knows them by. It never names a folder itself. */
    private readonly folders = new Map<number, string>();
    private expected: Array<{ name: string; folder: string; since: number }> = [];
    /** The files being written, which may not be on the disk yet. */
    private readonly taken = new Set<string>();

    /**
     * Asks for a folder.
     *
     * @param window - The window to ask over.
     * @returns The number to give {@link expect}, or null when the user picked none.
     */
    public async pick(window: BrowserWindow): Promise<number | null> {
        const { canceled, filePaths } = await dialog.showOpenDialog(window, {
            properties: ["openDirectory", "createDirectory"],
        });
        if (canceled || filePaths.length === 0) return null;
        const id = this.folders.size + 1;
        this.folders.set(id, filePaths[0]);
        return id;
    }

    /** Has the next download of this name go to a folder the user picked. */
    public expect(id: unknown, name: unknown): void {
        const folder = this.folders.get(id as number);
        if (folder === undefined || typeof name !== "string") return;
        this.expected.push({ name: plainName(name), folder, since: Date.now() });
    }

    /**
     * The path to save a download at, which no other file has, or undefined for one that is to ask for itself. The path
     * is kept for that download until {@link release}.
     */
    public pathFor(fileName: string): string | undefined {
        this.expected = this.expected.filter(({ since }) => Date.now() - since <= WAIT_MS);
        const index = this.expected.findIndex(({ name }) => name === plainName(fileName));
        if (index === -1) return undefined;
        const [{ folder }] = this.expected.splice(index, 1);

        // Only ever a name in the folder, whatever the message called the file.
        const { name, ext } = path.parse(path.basename(fileName));
        let at = path.join(folder, name + ext);
        for (let n = 1; this.taken.has(sameFileKey(at)) || fs.existsSync(at); n++) {
            at = path.join(folder, `${name} (${n})${ext}`);
        }
        this.taken.add(sameFileKey(at));
        return at;
    }

    /** Lets go of a path once its download is over: the file is there now, or it never will be. */
    public release(at: string): void {
        this.taken.delete(sameFileKey(at));
    }
}

export const downloadFolder = new DownloadFolder();
