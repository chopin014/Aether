/** The ring's tilt in the Aether mark. */
const TILT = (-16 * Math.PI) / 180;

/** The sizes an orbit is drawn at: beside a file's name, or over a video. */
export interface OrbitSize {
    width: number;
    height: number;
    /** The radius of the planet. */
    planet: number;
    /** The half-axes of the ring. */
    ring: [number, number];
    stroke: number;
    /** The radius of the people on the ring. */
    person: number;
}

/** The proportions of the Aether mark, a planet of 22 in a ring of 52 by 22.6, opened a little to fit people on it. */
function orbitSize(
    width: number,
    height: number,
    planet: number,
    open: number,
    stroke: number,
    person: number,
): OrbitSize {
    const scale = (planet / 22) * open;
    return { width, height, planet, ring: [52 * scale, 22.6 * scale], stroke, person };
}

export const ORBIT_SIZES = {
    small: orbitSize(110, 60, 18, 1.1, 2.5, 8),
    large: orbitSize(160, 96, 24, 1.02, 3, 11),
};

/** A point on the ring, by the angle around it in degrees: 0 is its right tip, 90 the front, 180 its left tip. */
export function ringPoint({ width, height, ring: [a, b] }: OrbitSize, degrees: number): [number, number] {
    const angle = (degrees * Math.PI) / 180;
    const x = a * Math.cos(angle);
    const y = b * Math.sin(angle);
    return [width / 2 + x * Math.cos(TILT) - y * Math.sin(TILT), height / 2 + x * Math.sin(TILT) + y * Math.cos(TILT)];
}

function round([x, y]: [number, number]): string {
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
}

/** The whole ring as a path, from its left tip along the front, so that progress is seen to come towards you. */
export function ringPath(size: OrbitSize): string {
    const left = round(ringPoint(size, 180));
    const right = round(ringPoint(size, 0));
    const arc = `A${size.ring.map((axis) => axis.toFixed(2)).join(" ")} -16 0 0`;
    return `M${left}${arc} ${right}${arc} ${left}`;
}

/** The half of the planet, with a little room around it, that the back of the ring passes behind. */
export function planetShadowPath({ width, height, planet }: OrbitSize): string {
    const radius = planet + 3;
    const from: [number, number] = [width / 2 - radius * Math.cos(TILT), height / 2 - radius * Math.sin(TILT)];
    const to: [number, number] = [width / 2 + radius * Math.cos(TILT), height / 2 + radius * Math.sin(TILT)];
    return `M${round(from)}A${radius} ${radius} 0 0 1 ${round(to)}Z`;
}
