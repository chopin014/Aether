import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@test-utils";

import { Orbit, type OrbitPerson } from "./Orbit";
import { ORBIT_SIZES, ringPoint } from "./orbitGeometry";

const people: OrbitPerson[] = ["Ana", "Bia", "Caio", "Davi"].map((name) => ({ id: `@${name}:x`, name, colour: "red" }));

/** The coloured parts of the ring, as [colour, start, length]. */
function parts(container: HTMLElement): Array<[string | null, number, number]> {
    return [...container.querySelectorAll('path[stroke][pathLength="100"]')].map((path) => [
        path.getAttribute("stroke"),
        Math.abs(Number(path.getAttribute("stroke-dashoffset"))),
        parseFloat(path.getAttribute("stroke-dasharray")!),
    ]);
}

describe("Orbit", () => {
    it("is a button when there is something to do, and a mark when not", () => {
        const onClick = vi.fn();
        const { rerender } = render(<Orbit icon="x" label="Download" onClick={onClick} people={[]} />);
        fireEvent.click(screen.getByRole("button", { name: "Download" }));
        expect(onClick).toHaveBeenCalled();
        rerender(<Orbit icon="x" people={[]} />);
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("seats the first three people on the ring", () => {
        render(<Orbit icon="x" people={people} />);
        const seated = ["Ana", "Bia", "Caio"].map((name) => screen.getByTitle(name));
        const [left] = ringPoint(ORBIT_SIZES.small, 180);
        expect(parseFloat(seated[1].style.left)).toBeCloseTo(left);
        expect(screen.queryByTitle("Davi")).toBeNull();
    });

    it("lays the parts end to end, never past a full ring", () => {
        const { container } = render(
            <Orbit
                icon="x"
                people={people}
                parts={[
                    { colour: "red", share: 0.25 },
                    { colour: "blue", share: 0.5 },
                    { colour: "green", share: 0.6 },
                ]}
                progress={1.2}
                progressLabel="a.zip"
            />,
        );
        expect(parts(container)).toEqual([
            ["red", 0, 25],
            ["blue", 25, 50],
            ["green", 75, 25],
        ]);
        expect(screen.getByRole("progressbar", { name: "a.zip" })).toHaveAttribute("aria-valuenow", "100");
    });
});
