import { app, shell } from "electron";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

/** Where Windows keeps the shortcuts that people start an app with. */
function shortcutFolders(): string[] {
    const appData = app.getPath("appData");
    const pinned = path.join(appData, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned");
    return [
        path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs"),
        app.getPath("desktop"),
        path.join(pinned, "TaskBar"),
        path.join(pinned, "StartMenu"),
    ];
}

/**
 * Make the shortcuts of this app start its launcher, which opens it at once: see launcher.ts. The installer and Windows
 * make them for the app itself, and an update leaves them as they are.
 * @param launcher - The launcher's program.
 */
export function useLauncherInShortcuts(launcher: string): void {
    if (!existsSync(launcher)) return;
    const program = process.execPath.toLowerCase();
    for (const folder of shortcutFolders()) {
        let names: string[] = [];
        try {
            names = readdirSync(folder).filter((name) => /aether.*\.lnk$/i.test(name));
        } catch {
            // It is only there once something is in it.
        }
        for (const name of names) {
            const file = path.join(folder, name);
            try {
                const { target, args, icon } = shell.readShortcutLink(file);
                // One with switches is someone's own, such as for another profile.
                if (target.toLowerCase() !== program || args) continue;
                // The icon is that of the target if it is not said, and the launcher has none.
                const icons = icon ? {} : { icon: process.execPath, iconIndex: 0 };
                shell.writeShortcutLink(file, "update", { target: launcher, ...icons });
            } catch (e) {
                console.warn(`Could not make ${name} start the launcher`, e);
            }
        }
    }
}
