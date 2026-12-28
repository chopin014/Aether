import { type BrowserWindow, dialog } from "electron";
import fs from "node:fs";
import path from "node:path";

/** How long the files may take to come before the folder is forgotten. */
const WAIT_MS = 30 * 60_000;

/** What is left of a name whatever a browser puts in place of the characters a file system does not take. */
function plainName(name: string): string {
    return name.replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Where files downloaded together go. The user picks one folder for all of them, rather than answering a save dialog
 * for each. Any other download keeps its own dialog.
 */
export class DownloadFolder {
    private folder?: string;
    /** The files still to come. */
    private expected: string[] = [];
    /** The paths given out, which may not be on the disk yet. */
    private readonly taken = new Set<string>();
    private pickedAt = 0;

    /**
     * Asks for the folder.
     *
     * @param window - The window to ask over.
     * @param names - The names of the files about to be downloaded.
     * @returns Whether a folder was picked.
     */
    public async pick(window: BrowserWindow, names: unknown): Promise<boolean> {
        if (!Array.isArray(names) || !names.every((name) => typeof name === "string")) return false;
        const { canceled, filePaths } = await dialog.showOpenDialog(window, {
            properties: ["openDirectory", "createDirectory"],
        });
        if (canceled || filePaths.length === 0) return false;
        this.folder = filePaths[0];
        this.expected = names.map(plainName);
        this.taken.clear();
        this.pickedAt = Date.now();
        return true;
    }

    /**
     * The path to save a download at, which no other file has, or undefined for one that is not among the files the
     * folder was picked for.
     */
    public pathFor(fileName: string): string | undefined {
        if (!this.folder || Date.now() - this.pickedAt > WAIT_MS) return undefined;
        const index = this.expected.indexOf(plainName(fileName));
        if (index === -1) return undefined;
        this.expected.splice(index, 1);

        // Only ever a name in the folder, whatever the message called the file.
        const { name, ext } = path.parse(path.basename(fileName));
        let at = path.join(this.folder, name + ext);
        for (let n = 1; this.taken.has(at) || fs.existsSync(at); n++) {
            at = path.join(this.folder, `${name} (${n})${ext}`);
        }
        this.taken.add(at);
        return at;
    }
}

export const downloadFolder = new DownloadFolder();
