/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";

import { VIEWING_AS_ROLE_CLASS, watchWindowControlsTheme } from "./watchWindowControlsTheme";

const light = { backgroundColor: "rgb(255, 255, 255)", color: "rgb(76, 80, 112)" };
const dark = { backgroundColor: "rgb(18, 20, 42)", color: "rgb(154, 156, 192)" };

afterEach(() => vi.restoreAllMocks());

describe("watchWindowControlsTheme", () => {
    it("updates from resolved colours on body and completed stylesheet changes, skipping duplicates", async () => {
        let colors = light;
        vi.spyOn(window, "getComputedStyle").mockImplementation(() => colors as CSSStyleDeclaration);
        const update = vi.fn();
        const stop = watchWindowControlsTheme(update);
        const meta = document.createElement("meta");
        meta.name = "theme-color";
        document.head.appendChild(meta);
        try {
            expect(update).toHaveBeenLastCalledWith(light.backgroundColor, light.color);
            colors = dark;
            document.body.classList.add("cpd-theme-dark");
            await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(dark.backgroundColor, dark.color));
            document.body.classList.add("mx_DesktopShell");
            await new Promise<void>((resolve) => queueMicrotask(resolve));
            expect(update).toHaveBeenCalledTimes(2);
            colors = light;
            meta.content = light.backgroundColor;
            await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(light.backgroundColor, light.color));
            expect(document.body.children).toHaveLength(0);
        } finally {
            stop();
            meta.remove();
            document.body.className = "";
        }
    });
    it("puts the buttons on the arrival's sky while it is on screen", async () => {
        vi.spyOn(window, "getComputedStyle").mockReturnValue(dark as CSSStyleDeclaration);
        const update = vi.fn();
        const stop = watchWindowControlsTheme(update);
        try {
            expect(update).toHaveBeenLastCalledWith(dark.backgroundColor, dark.color);
            document.body.classList.add("mx_MatrixChat_arrival");
            await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith("#05060c", "#9a9cc0"));
            document.body.classList.remove("mx_MatrixChat_arrival");
            await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(dark.backgroundColor, dark.color));
        } finally {
            stop();
            document.body.className = "";
        }
    });

    it("takes the colours of the View Server As Role notice while it runs under the buttons", async () => {
        const accent = { backgroundColor: "rgb(88, 101, 242)", color: "rgb(255, 255, 255)" };
        vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
            (element as HTMLElement).style.background.includes("accent")
                ? (accent as CSSStyleDeclaration)
                : (dark as CSSStyleDeclaration),
        );
        const update = vi.fn();
        const stop = watchWindowControlsTheme(update);
        try {
            expect(update).toHaveBeenLastCalledWith(dark.backgroundColor, dark.color);
            document.body.classList.add(VIEWING_AS_ROLE_CLASS);
            await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(accent.backgroundColor, accent.color));
            document.body.classList.remove(VIEWING_AS_ROLE_CLASS);
            await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(dark.backgroundColor, dark.color));
        } finally {
            stop();
            document.body.className = "";
        }
    });

    it("stops watching when the renderer page is unloaded", async () => {
        vi.spyOn(window, "getComputedStyle").mockReturnValue(light as CSSStyleDeclaration);
        const update = vi.fn();
        const stop = watchWindowControlsTheme(update);
        window.dispatchEvent(new Event("pagehide"));
        document.body.classList.add("mx_DesktopShell");
        await new Promise<void>((resolve) => queueMicrotask(resolve));
        expect(update).toHaveBeenCalledOnce();
        document.body.className = "";
        stop();
    });
});
