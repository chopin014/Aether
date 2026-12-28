// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { noteLanguageFile, preloadStartupFiles, rememberStartupFiles } from "./StartupFiles";

const setBuild = (build: string): void => {
    document.body.innerHTML = "";
    const script = document.createElement("script");
    script.type = "text/plain";
    script.setAttribute("src", `bundles/${build}/bundle.js`);
    document.body.append(script);
};
const addTheme = (href: string, disabled: boolean): void => {
    const link = document.createElement("link");
    link.setAttribute("data-mx-theme", href);
    link.setAttribute("href", href);
    link.disabled = disabled;
    document.head.append(link);
};
const preloads = (): (string | null)[][] =>
    [...document.head.querySelectorAll('link[rel="preload"]')].map((link) =>
        ["href", "as", "crossorigin"].map((name) => link.getAttribute(name)),
    );

describe("StartupFiles", () => {
    beforeEach(() => setBuild("one"));
    afterEach(() => {
        window.localStorage.clear();
        document.head.innerHTML = "";
    });

    it("asks for the theme and language of the last start of this build", () => {
        addTheme("bundles/one/theme-dark.css", false);
        addTheme("bundles/one/theme-light.css", true);
        noteLanguageFile("i18n/en_EN.abc.json");
        rememberStartupFiles();
        preloadStartupFiles();
        expect(preloads()).toEqual([
            ["bundles/one/theme-dark.css", "style", null],
            ["i18n/en_EN.abc.json", "fetch", "anonymous"],
        ]);
    });

    it("asks for nothing after an update", () => {
        addTheme("bundles/one/theme-dark.css", false);
        rememberStartupFiles();
        setBuild("two");
        preloadStartupFiles();
        expect(preloads()).toEqual([]);
    });

    it("never asks for a file outside of the app, whatever was stored", () => {
        window.localStorage.setItem(
            "aether_startup_files",
            JSON.stringify({
                build: "bundles/one/bundle.js",
                files: ["https://elsewhere.example/a.js", "//b.example/b.js"],
            }),
        );
        preloadStartupFiles();
        expect(preloads()).toEqual([]);
        window.localStorage.setItem("aether_startup_files", "{broken");
        expect(() => preloadStartupFiles()).not.toThrow();
    });
});
