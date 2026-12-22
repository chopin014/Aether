import { describe, expect, it } from "vitest";

import { drawWindowButtons, windowButtonAt, windowButtonTargets } from "./window-buttons.js";

const COLORS = { color: "#000000", symbolColor: "rgb(255, 128, 0)" };

/** Draw the buttons into a grey picture, and return a function that shows a part of it as text. */
function draw(scale: number, maximized: boolean, width = 160): (left: number, top: number, size: number) => string[] {
    const height = 50 * scale;
    const pixels = new Uint8Array(width * height * 4).fill(99);
    drawWindowButtons(pixels, width, scale, 48, maximized, COLORS);
    return (left, top, size) =>
        Array.from({ length: size }, (_, y) =>
            Array.from({ length: size }, (_, x) => {
                const at = ((top + y) * width + left + x) * 4;
                const [blue, green, red, alpha] = pixels.subarray(at, at + 4);
                if (alpha === 99) return "?";
                expect([blue, green, alpha]).toEqual([0, Math.round((red * 128) / 255), 255]);
                return red === 0 ? "." : red === 255 ? "#" : "+";
            }).join(""),
        );
}

describe("drawWindowButtons", () => {
    it("draws minimize, maximize and close in the top right corner", () => {
        const part = draw(1, false);
        const line = "..........";
        expect(part(40, 19, 10)).toEqual([line, line, line, line, line, "##########", line, line, line, line]);
        expect(part(86, 19, 10)).toEqual([
            "++######++",
            "++......++",
            ...Array(6).fill("#........#"),
            "++......++",
            "++######++",
        ]);
        expect(part(132, 19, 10)).toEqual([
            "#........#",
            ".#......#.",
            "..#....#..",
            "...#..#...",
            "....##....",
            "....##....",
            "...#..#...",
            "..#....#..",
            ".#......#.",
            "#........#",
        ]);
    });

    it("draws the button that restores a maximized window", () => {
        // One square in front of another, of which only the top and the right side show.
        expect(draw(1, true)(86, 19, 10)).toEqual([
            "..+++##+++",
            ".........+",
            "++####++.+",
            "++....++.#",
            "#......#.#",
            "#......#.+",
            "#......#.+",
            "#......#.+",
            "++....++..",
            "++####++..",
        ]);
    });

    it("draws larger ones on a display with a scale", () => {
        const part = draw(2, false, 320);
        expect(
            part(80, 38, 20)
                .map((row) => row[0])
                .join(""),
        ).toBe(".........##.........");
        expect(part(264, 38, 20)[0]).toBe("##................##");
    });

    it("changes nothing but the corner", () => {
        const part = draw(1, false);
        expect(part(21, 0, 2)).toEqual(["?.", "?."]);
        expect(part(158, 47, 2)).toEqual(["..", "??"]);
    });

    it("leaves a picture alone that is too small for them", () => {
        expect(draw(1, false, 100)(0, 0, 1)).toEqual(["?"]);
    });
});

describe("windowButtonAt", () => {
    const targets = windowButtonTargets(400, 1.5, 48);
    const at = (x: number, y: number): string | undefined => windowButtonAt(targets, { x, y, at: 0 });

    it("tells which button was clicked", () => {
        expect([at(194, 0), at(261, 71), at(300, 30), at(399, 0)]).toEqual([
            "minimize",
            "minimize",
            "maximize",
            "close",
        ]);
    });

    it("leaves other clicks to the page", () => {
        expect([at(192, 0), at(399, 72), at(10, 10)]).toEqual([undefined, undefined, undefined]);
        expect(windowButtonAt([[0, 0, 9, 9, "opens !close:server"]], { x: 1, y: 1, at: 0 })).toBeUndefined();
    });
});
