// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";

import { drawnPicture } from "./drawnPicture";

function image(props: Partial<HTMLImageElement>): HTMLImageElement {
    const element = document.createElement("img");
    for (const [name, value] of Object.entries(props)) Object.defineProperty(element, name, { value });
    return element;
}

describe("drawnPicture", () => {
    it("gives the address and natural size of what is on the screen", () => {
        const shown = image({
            complete: true,
            naturalWidth: 800,
            naturalHeight: 600,
            src: "https://server/thumb.png",
            currentSrc: "",
        });
        expect(drawnPicture(shown)).toEqual({ src: "https://server/thumb.png", width: 800, height: 600 });
    });

    it("gives nothing for a picture that has not arrived or failed", () => {
        expect(drawnPicture(null)).toBeUndefined();
        expect(drawnPicture(image({ complete: false, naturalWidth: 800, naturalHeight: 600 }))).toBeUndefined();
        expect(drawnPicture(image({ complete: true, naturalWidth: 0, naturalHeight: 0 }))).toBeUndefined();
    });
});
