import { describe, expect, it, vi } from "vitest";

import { desktopCategories, FlatpakApps, flatpakExportDirs } from "./FlatpakApps.js";

describe("FlatpakApps", () => {
    it("reads the categories of the main desktop entry only", () => {
        const text =
            "[Desktop Action win]\nCategories=Game;\n[Desktop Entry]\nName=Zen\nCategories=Network;WebBrowser;\n";
        expect(desktopCategories(text)).toEqual(["Network", "WebBrowser"]);
        expect(desktopCategories("[Desktop Entry]\nName=No categories\n")).toEqual([]);
    });

    it("looks in the user's installation first, then the system's, and remembers the answer", async () => {
        const read = vi.fn(async (path: string) => {
            if (path === "/sys/com.valvesoftware.Steam.desktop") return "[Desktop Entry]\nCategories=Network;Game;\n";
            if (path === "/user/app.zen_browser.zen.desktop") return "[Desktop Entry]\nCategories=WebBrowser;\n";
            throw new Error("ENOENT");
        });
        const apps = new FlatpakApps(["/user", "/sys"], read);
        expect(await apps.isGame("com.valvesoftware.Steam")).toBe(true);
        expect(await apps.isGame("app.zen_browser.zen")).toBe(false);
        expect(await apps.isGame("org.not.Installed")).toBeUndefined();
        expect(await apps.isGame("app.zen_browser.zen")).toBe(false);
        expect(read).toHaveBeenCalledTimes(5);
    });

    it("never reads a path made from an id that is not an app id", async () => {
        const read = vi.fn(async () => "[Desktop Entry]\nCategories=Utility;\n");
        const apps = new FlatpakApps(["/user"], read);
        expect(await apps.isGame("../../etc/passwd")).toBeUndefined();
        expect(await apps.isGame("zen")).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
    });

    it("finds the user's installation under XDG_DATA_HOME", () => {
        expect(flatpakExportDirs({ XDG_DATA_HOME: "/d" })).toEqual([
            "/d/flatpak/exports/share/applications",
            "/var/lib/flatpak/exports/share/applications",
        ]);
    });
});
