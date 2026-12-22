import { logger } from "matrix-js-sdk/src/logger";

const STORAGE_KEY = "aether_startup_files";
/** More than any start asks for, so that a broken list cannot hold a start up. */
const MAX_FILES = 20;

interface StartupFiles {
    /** The entry script of the build that the files belong to. */
    build: string;
    /** The files, relative to the page. */
    files: string[];
}

const languageFiles = new Set<string>();

/** The folder that the page is in. */
const folder = (): string => window.location.href.replace(/[?#].*$/, "").replace(/[^/]*$/, "");
/** Its name changes with each build. */
const currentBuild = (): string =>
    document.querySelector<HTMLScriptElement>('script[src*="bundle"]')?.getAttribute("src") ?? "";

/**
 * Ask for the theme and the language of the last start all at once, as the first thing of this one. The app otherwise
 * only finds out one by one that it needs them, each time waiting for the answer. On desktop those answers also come
 * from the host, which is busy showing the window by then.
 */
export function preloadStartupFiles(): void {
    try {
        const saved: StartupFiles | null = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null");
        if (!saved?.build || saved.build !== currentBuild()) return;
        for (const file of saved.files.slice(0, MAX_FILES)) {
            // Only ever files of the app itself.
            if (!new URL(file, folder()).href.startsWith(folder())) continue;
            const link = document.createElement("link");
            link.rel = "preload";
            if (file.endsWith(".css")) {
                link.as = "style";
            } else {
                // The attributes with which the browser hands a preloaded file to `fetch`.
                link.as = "fetch";
                link.crossOrigin = "anonymous";
            }
            link.href = file;
            document.head.append(link);
        }
    } catch (e) {
        logger.warn("Could not preload the files of the last start", e);
    }
}

/** Note that a language file is in use, for {@link rememberStartupFiles}. */
export function noteLanguageFile(file: string): void {
    languageFiles.add(file);
}

/** Save which theme and language files this start used, for {@link preloadStartupFiles} in the next one. */
export function rememberStartupFiles(): void {
    try {
        const base = folder();
        const themes = [...document.querySelectorAll<HTMLLinkElement>("link[data-mx-theme]")]
            .filter((link) => !link.disabled && link.href.startsWith(base))
            .map((link) => link.href.slice(base.length));
        const languages = [...languageFiles];
        // Only the desktop app asks for the list of languages under an address that stays the same.
        if (window.location.protocol === "vector:") languages.unshift("i18n/languages.json");
        const saved: StartupFiles = { build: currentBuild(), files: [...themes, ...languages] };
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch (e) {
        logger.warn("Could not remember the files of this start", e);
    }
}

/** Do {@link rememberStartupFiles} a little later, when the open room and its files are there and the app is less busy. */
export function rememberStartupFilesSoon(): void {
    setTimeout(rememberStartupFiles, 2000);
}
