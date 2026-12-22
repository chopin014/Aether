import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const { shell, folders } = vi.hoisted(() => ({
    shell: { readShortcutLink: vi.fn(), writeShortcutLink: vi.fn() },
    folders: { root: "" },
}));
vi.mock("electron", () => ({ app: { getPath: (name: string) => `${folders.root}/${name}` }, shell }));

const { useLauncherInShortcuts } = await import("./windows-shortcuts.js");

describe("useLauncherInShortcuts", () => {
    let launcher: string;
    const taskBar = "appData/Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar";

    beforeEach(async () => {
        folders.root = await mkdtemp(path.join(tmpdir(), "shortcuts-"));
        launcher = path.join(folders.root, "aether-launcher.exe");
        await writeFile(launcher, "");
        for (const folder of ["desktop", taskBar]) await mkdir(path.join(folders.root, folder), { recursive: true });
        await writeFile(path.join(folders.root, "desktop", "Aether.lnk"), "");
        await writeFile(path.join(folders.root, "desktop", "Other.lnk"), "");
        await writeFile(path.join(folders.root, taskBar, "Aether (2).lnk"), "");
    });

    afterEach(async () => {
        vi.resetAllMocks();
        await rm(folders.root, { recursive: true, force: true });
    });

    it("makes the app's shortcuts start the launcher, with the app's icon", () => {
        shell.readShortcutLink.mockImplementation((file: string) => ({
            target: process.execPath.toUpperCase(),
            args: "",
            icon: file.includes("desktop") ? "C:\\own.ico" : "",
        }));
        useLauncherInShortcuts(launcher);
        expect(shell.writeShortcutLink.mock.calls).toEqual([
            [path.join(folders.root, "desktop", "Aether.lnk"), "update", { target: launcher }],
            [
                path.join(folders.root, taskBar, "Aether (2).lnk"),
                "update",
                { target: launcher, icon: process.execPath, iconIndex: 0 },
            ],
        ]);
    });

    it("leaves shortcuts to other programs and ones with switches alone", () => {
        shell.readShortcutLink
            .mockReturnValueOnce({ target: "C:\\Other\\Aether.exe", args: "" })
            .mockReturnValueOnce({ target: process.execPath, args: "--profile work" });
        useLauncherInShortcuts(launcher);
        expect(shell.readShortcutLink).toHaveBeenCalledTimes(2);
        expect(shell.writeShortcutLink).not.toHaveBeenCalled();
    });

    it("goes on after one that cannot be read, and does nothing without a launcher", async () => {
        shell.readShortcutLink
            .mockImplementationOnce(() => {
                throw new Error("broken");
            })
            .mockReturnValueOnce({ target: process.execPath, args: "", icon: "x" });
        useLauncherInShortcuts(launcher);
        expect(shell.writeShortcutLink).toHaveBeenCalledTimes(1);
        await rm(launcher);
        useLauncherInShortcuts(launcher);
        expect(shell.readShortcutLink).toHaveBeenCalledTimes(2);
    });
});
