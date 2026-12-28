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

    it("takes the files it is told of, once each, and no other", async () => {
        const downloads = new DownloadFolder();
        const id = await downloads.pick(window);
        expect(downloads.pathFor("a.psd")).toBeUndefined();
        downloads.expect(id, "a.psd");
        expect(downloads.pathFor("other.zip")).toBeUndefined();
        expect(downloads.pathFor("a.psd")).toBe(path.join(folder, "a.psd"));
        expect(downloads.pathFor("a.psd")).toBeUndefined();
        // The browser replaces what a file system does not take.
        downloads.expect(id, "what?.txt");
        expect(downloads.pathFor("what_.txt")).toBe(path.join(folder, "what_.txt"));
    });

    it("never writes over a file, nor over one still being written", async () => {
        fs.writeFileSync(path.join(folder, "a.txt"), "mine");
        const downloads = new DownloadFolder();
        const next = async (name: string): Promise<string | undefined> => {
            // The same folder, picked again for each.
            downloads.expect(await downloads.pick(window), name);
            return downloads.pathFor(name);
        };
        await expect(next("a.txt")).resolves.toBe(path.join(folder, "a (1).txt"));
        await expect(next("a.txt")).resolves.toBe(path.join(folder, "a (2).txt"));
        // Some file systems take these for the same file.
        await expect(next("A (2).txt")).resolves.toBe(path.join(folder, "A (2) (1).txt"));
        downloads.release(path.join(folder, "a (1).txt"));
        await expect(next("a.txt")).resolves.toBe(path.join(folder, "a (1).txt"));
    });

    it("sends each file to the folder that was picked for it", async () => {
        const other = path.join(folder, "other");
        const downloads = new DownloadFolder();
        const first = await downloads.pick(window);
        vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [other] });
        const second = await downloads.pick(window);
        downloads.expect(second, "b.txt");
        downloads.expect(first, "a.txt");
        expect(downloads.pathFor("a.txt")).toBe(path.join(folder, "a.txt"));
        expect(downloads.pathFor("b.txt")).toBe(path.join(other, "b.txt"));
    });

    it("stays in the folder", async () => {
        const downloads = new DownloadFolder();
        downloads.expect(await downloads.pick(window), "../../up.txt");
        expect(downloads.pathFor("../../up.txt")).toBe(path.join(folder, "up.txt"));
    });

    it("takes nothing without a folder that was picked", async () => {
        const downloads = new DownloadFolder();
        vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] });
        const id = await downloads.pick(window);
        expect(id).toBeNull();
        for (const unknown of [id, 1, "/etc"]) downloads.expect(unknown, "a.txt");
        expect(downloads.pathFor("a.txt")).toBeUndefined();
    });

    it("stops waiting for a file that does not come", async () => {
        vi.useFakeTimers();
        const downloads = new DownloadFolder();
        downloads.expect(await downloads.pick(window), "a.txt");
        vi.advanceTimersByTime(61_000);
        expect(downloads.pathFor("a.txt")).toBeUndefined();
    });
});
