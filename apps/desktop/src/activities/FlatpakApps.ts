import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** Flatpak application ids: reverse-DNS names, never paths. */
const APP_ID = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$/;

/** Where Flatpak exports the desktop entries of installed apps: the user's installation first, then the system's. */
export function flatpakExportDirs(env: NodeJS.ProcessEnv = process.env): string[] {
    const dataHome = env.XDG_DATA_HOME || path.join(homedir(), ".local/share");
    return [path.join(dataHome, "flatpak/exports/share/applications"), "/var/lib/flatpak/exports/share/applications"];
}

/** The `Categories` of a desktop entry's main `[Desktop Entry]` group. */
export function desktopCategories(text: string): string[] {
    let inEntry = false;
    for (const raw of text.split("\n")) {
        const line = raw.trim();
        if (line.startsWith("[")) {
            inEntry = line === "[Desktop Entry]";
            continue;
        }
        if (inEntry && line.startsWith("Categories=")) {
            return line
                .slice("Categories=".length)
                .split(";")
                .map((c) => c.trim())
                .filter(Boolean);
        }
    }
    return [];
}

/**
 * Tells whether a Flatpak app is a game, by the categories in its own desktop entry. Every app on Flathub lists them,
 * and games and game launchers (Steam, Heroic, Lutris, Prism Launcher) list `Game`.
 */
export class FlatpakApps {
    private readonly cache = new Map<string, Promise<boolean | undefined>>();

    public constructor(
        private readonly dirs: string[] = flatpakExportDirs(),
        private readonly read: (file: string) => Promise<string> = (file) => readFile(file, "utf8"),
    ) {}

    /** True for a game, false for an app that is not one, undefined when its desktop entry cannot be read. */
    public isGame(appId: string): Promise<boolean | undefined> {
        if (!APP_ID.test(appId)) return Promise.resolve(undefined);
        let result = this.cache.get(appId);
        if (!result) {
            result = this.lookUp(appId);
            this.cache.set(appId, result);
        }
        return result;
    }

    private async lookUp(appId: string): Promise<boolean | undefined> {
        for (const dir of this.dirs) {
            const text = await this.read(path.join(dir, `${appId}.desktop`)).catch(() => undefined);
            if (text !== undefined) return desktopCategories(text).includes("Game");
        }
        return undefined;
    }
}
