/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { describe, expect, it, vi } from "vitest";

import { ARRIVAL_SHOTS, ArrivalScene, ease, sunClearance } from "./ArrivalScene";

const DEG = Math.PI / 180;

describe("ArrivalScene", () => {
    it("keeps the sun behind the planet at dawn and just over its edge at sunrise", () => {
        expect(sunClearance(ARRIVAL_SHOTS.dawn)).toBeLessThan(-0.5 * DEG);
        const sunrise = sunClearance(ARRIVAL_SHOTS.sunrise);
        expect(sunrise).toBeGreaterThan(0);
        // Close enough to the edge that the sun reads as rising over it.
        expect(sunrise).toBeLessThan(1 * DEG);
    });

    it("lights the planet from the front for the waiting shots, with the sun out of view", () => {
        for (const shot of [ARRIVAL_SHOTS.orbit, ARRIVAL_SHOTS.arrived]) {
            expect(sunClearance(shot)).toBeGreaterThan(60 * DEG);
        }
    });

    it("eases start at 0 and end at 1", () => {
        for (const curve of Object.values(ease)) {
            expect(curve(0)).toBeCloseTo(0);
            expect(curve(1)).toBeCloseTo(1);
            expect(curve(0.5)).toBeGreaterThan(0);
            expect(curve(0.5)).toBeLessThan(1);
        }
    });

    it("returns null where WebGL2 is unavailable", () => {
        const canvas = document.createElement("canvas");
        vi.spyOn(canvas, "getContext").mockReturnValue(null);
        expect(ArrivalScene.create(canvas)).toBeNull();
    });

    it("draws, moves and lets go of its GPU context", async () => {
        const canvas = document.createElement("canvas");
        canvas.style.cssText = "width:160px;height:100px";
        document.body.appendChild(canvas);
        let now = 0;
        const scene = ArrivalScene.create(canvas, { shot: "dawn", clockOrigin: 0, now: () => now });
        // Browsers without WebGL2 in the test run skip this test's checks.
        if (!scene) return;
        const moved = scene.moveTo("sunrise", 2);
        now = 2500;
        scene.renderAt(2.5);
        await moved;
        const gl = canvas.getContext("webgl2")!;
        const pixel = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        expect(gl.getError()).toBe(gl.NO_ERROR);
        scene.dispose();
        expect(gl.isContextLost()).toBe(true);
        canvas.remove();
    });
});
