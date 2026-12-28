import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type BrowserWindow, dialog } from "electron";

import { DownloadFolder } from "./download-folder.js";

vi.mock("electron", () => ({ dialog: { showOpenDialog: vi.fn() } }));

const window = {} as BrowserWindow;

describe("DownloadFolder", () => {
    let folder: string;

    beforeEach(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), "aether-downloads-"));
        vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [folder] });
    });

    afterEach(() => {
        vi.useRealTimers();
        fs.rmSync(folder, { recursive: true });
    });

    it("takes the files it was picked for, once each, and no other", async () => {
        const downloads = new DownloadFolder();
        expect(downloads.pathFor("a.psd")).toBeUndefined();
        await expect(downloads.pick(window, ["a.psd", "what?.txt"])).resolves.toBe(true);
        expect(downloads.pathFor("other.zip")).toBeUndefined();
        expect(downloads.pathFor("a.psd")).toBe(path.join(folder, "a.psd"));
        expect(downloads.pathFor("a.psd")).toBeUndefined();
        // The browser replaces what a file system does not take.
        expect(downloads.pathFor("what_.txt")).toBe(path.join(folder, "what_.txt"));
    });

    it("never writes over a file", async () => {
        fs.writeFileSync(path.join(folder, "a.txt"), "mine");
        const downloads = new DownloadFolder();
        await downloads.pick(window, ["a.txt", "a.txt"]);
        expect(downloads.pathFor("a.txt")).toBe(path.join(folder, "a (1).txt"));
        expect(downloads.pathFor("a.txt")).toBe(path.join(folder, "a (2).txt"));
    });

    it("stays in the folder", async () => {
        const downloads = new DownloadFolder();
        await downloads.pick(window, ["../../up.txt"]);
        expect(downloads.pathFor("../../up.txt")).toBe(path.join(folder, "up.txt"));
    });

    it("picks nothing when the dialog is cancelled or the names are not names", async () => {
        const downloads = new DownloadFolder();
        await expect(downloads.pick(window, "a.txt")).resolves.toBe(false);
        await expect(downloads.pick(window, [1])).resolves.toBe(false);
        expect(dialog.showOpenDialog).not.toHaveBeenCalled();
        vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] });
        await expect(downloads.pick(window, ["a.txt"])).resolves.toBe(false);
        expect(downloads.pathFor("a.txt")).toBeUndefined();
    });

    it("forgets the folder after a while", async () => {
        vi.useFakeTimers();
        const downloads = new DownloadFolder();
        await downloads.pick(window, ["a.txt"]);
        vi.advanceTimersByTime(31 * 60_000);
        expect(downloads.pathFor("a.txt")).toBeUndefined();
    });
});
