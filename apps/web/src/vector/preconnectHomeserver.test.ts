// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { preconnectHomeserver } from "./preconnectHomeserver.ts";

const preconnects = (): HTMLLinkElement[] => [
    ...document.head.querySelectorAll<HTMLLinkElement>("link[rel=preconnect]"),
];

describe("preconnectHomeserver", () => {
    beforeEach(() => {
        localStorage.clear();
        document.head.querySelectorAll("link[rel=preconnect]").forEach((link) => link.remove());
    });

    afterEach(() => {
        delete window.electron;
    });

    it("connects to the signed-in homeserver's origin, without credentials", () => {
        localStorage.setItem("mx_user_id", "@alice:example.org");
        localStorage.setItem("mx_hs_url", "https://matrix.example.org/prefix/");

        preconnectHomeserver();

        expect(preconnects()).toHaveLength(1);
        expect(preconnects()[0]!.getAttribute("href")).toBe("https://matrix.example.org");
        expect(preconnects()[0]!.getAttribute("crossorigin")).toBe("anonymous");
    });

    it("does nothing when nobody is signed in", () => {
        localStorage.setItem("mx_hs_url", "https://matrix.example.org");

        preconnectHomeserver();

        expect(preconnects()).toHaveLength(0);
    });

    it.each(["not a url", "javascript:alert(1)", "file:///etc/passwd"])("ignores a homeserver URL of %s", (hsUrl) => {
        localStorage.setItem("mx_user_id", "@alice:example.org");
        localStorage.setItem("mx_hs_url", hsUrl);

        preconnectHomeserver();

        expect(preconnects()).toHaveLength(0);
    });

    it("leaves the desktop app to its main process", () => {
        localStorage.setItem("mx_user_id", "@alice:example.org");
        localStorage.setItem("mx_hs_url", "https://matrix.example.org");
        window.electron = {} as typeof window.electron;

        preconnectHomeserver();

        expect(preconnects()).toHaveLength(0);
    });
});
