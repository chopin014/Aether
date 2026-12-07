/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { ARRIVAL_VERTEX_SHADER, arrivalFragmentShader } from "./arrivalShader";

type Vec3 = [number, number, number];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const normalize = (a: Vec3): Vec3 => scale(a, 1 / Math.hypot(a[0], a[1], a[2]));
/** Rotates v about the unit axis k by angle a (Rodrigues). */
const rotate = (v: Vec3, k: Vec3, a: number): Vec3 => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    return add(add(scale(v, c), scale(cross(k, v), s)), scale(k, dot(k, v) * (1 - c)));
};
const DEG = Math.PI / 180;

/** Turns a vector from the planet's upright frame into the logo's pose: rings opened toward +Z, leaning 16°. */
const pose = (v: Vec3): Vec3 => rotate(rotate(v, [1, 0, 0], 0.26), [0, 0, 1], 16 * DEG);

/** The ring plane's normal and one direction in it. */
const RING_N: Vec3 = normalize(pose([0, 1, 0]));
const RING_X: Vec3 = normalize(pose([1, 0, 0]));

/**
 * Where the sun sits, fixed in the world: front right, only a few degrees off the ring plane. Being near that
 * plane is what lets the sunrise, seen from behind the planet, show the rings almost edge-on.
 */
const SUN: Vec3 = normalize(add(add(scale(RING_X, 0.95), scale(normalize(pose([0, 0, 1])), 0.3)), scale(RING_N, 0.12)));

/** The window's background before the page paints (#05060c). The scene is drawn over it. */
const VOID: Vec3 = [5 / 255, 6 / 255, 12 / 255];

/** Radius of the satellite's orbit, just outside the rings. */
const SATELLITE_ORBIT = 2.95;

/**
 * A camera position and everything the scene's mood depends on. Angles are in radians around the planet:
 * `azimuth` around the world's vertical axis (0 looks from +Z), `elevation` above the equator.
 */
export interface ArrivalShot {
    azimuth: number;
    elevation: number;
    distance: number;
    /** Moves the planet on screen, in units of half the window height. */
    shiftX: number;
    shiftY: number;
    roll: number;
    /** Tangent of half the vertical field of view. */
    tanFov: number;
    exposure: number;
    stars: number;
    nebula: number;
    atmosphere: number;
    /** Brightness of the satellite. 0 hides it. */
    satellite: number;
    /** Extra sun glare, used to carry the person into the app. */
    flare: number;
    /** How much of the rings shows (1 = as lit). */
    rings: number;
}

type ShotKey = keyof ArrivalShot;
const SHOT_KEYS: ShotKey[] = [
    "azimuth",
    "elevation",
    "distance",
    "shiftX",
    "shiftY",
    "roll",
    "tanFov",
    "exposure",
    "stars",
    "nebula",
    "atmosphere",
    "satellite",
    "flare",
    "rings",
];

/** The camera's right and up vectors for a camera at `dir` (from the planet) looking at it, before roll. */
function cameraBasis(dir: Vec3): { fwd: Vec3; right: Vec3; up: Vec3 } {
    const fwd = scale(dir, -1);
    const right = normalize(cross(fwd, [0, 1, 0]));
    return { fwd, right, up: cross(right, fwd) };
}

/**
 * Camera placement for the "sunrise" shots, on the far side of the planet from the sun. The camera sits `angle`
 * away from the line through the sun and the planet, so the sun stands just that far from the planet's centre.
 * Of all such places it takes the one where the ring plane is seen opened by `ringOpen`, then rolls the camera so
 * the sun rises over the top of the planet, `sunLean` to the left.
 */
function sunriseCamera(
    angle: number,
    ringOpen: number,
    sunLean: number,
): { azimuth: number; elevation: number; roll: number } {
    const back = scale(SUN, -1);
    const a = normalize(cross(back, [0, 1, 0]));
    const b = cross(back, a);
    let best: Vec3 = back;
    let bestScore = Infinity;
    for (let i = 0; i < 720; i++) {
        const phi = (i / 720) * Math.PI * 2;
        const c = rotate(back, add(scale(a, Math.cos(phi)), scale(b, Math.sin(phi))), angle);
        const open = Math.asin(dot(c, RING_N));
        const score = Math.abs(open - ringOpen);
        if (score < bestScore) {
            bestScore = score;
            best = c;
        }
    }
    const { right, up } = cameraBasis(best);
    const sunOnScreen = Math.atan2(dot(SUN, up), dot(SUN, right));
    return {
        azimuth: Math.atan2(best[0], best[2]),
        elevation: Math.asin(best[1]),
        roll: Math.PI / 2 + sunLean - sunOnScreen,
    };
}

const WELCOME_DISTANCE = 9;
const PLANET_ANGLE = Math.asin(1 / WELCOME_DISTANCE);
/** How far the rings open toward the camera in the sunrise: just enough for their far side to rise past the edge. */
const RING_OPEN = 3 * DEG;

/** The named shots of the arrival. */
/** The camera for one step of making Aether yours: the planet on the right, a little further round each time. */
function setupShot(step: number): ArrivalShot {
    return {
        azimuth: (12 + step * 13) * DEG,
        elevation: (7 + (step % 2) * 4) * DEG,
        distance: 7.3 + (step % 2) * 0.3,
        shiftX: 0.74,
        shiftY: -0.04,
        roll: 0,
        tanFov: 0.44,
        exposure: 1.05,
        stars: 0.5,
        nebula: 1,
        atmosphere: 1.05,
        satellite: 1,
        flare: 0,
        rings: 1,
    };
}

export const ARRIVAL_SHOTS = {
    /** First frame: black, the planet unlit, the sun still behind it. */
    dawn: {
        ...sunriseCamera(PLANET_ANGLE - 1.2 * DEG, RING_OPEN, 8 * DEG),
        distance: WELCOME_DISTANCE,
        shiftX: 0,
        shiftY: -1.62,
        tanFov: 0.112,
        exposure: 0,
        stars: 0,
        nebula: 0,
        atmosphere: 0.4,
        satellite: 0,
        flare: 0,
        rings: 0.5,
    },
    /** The welcome: the sun has just risen over the planet's edge and backlights the rings. */
    sunrise: {
        ...sunriseCamera(PLANET_ANGLE + 0.45 * DEG, RING_OPEN, 8 * DEG),
        distance: WELCOME_DISTANCE,
        shiftX: 0,
        shiftY: -1.66,
        tanFov: 0.112,
        exposure: 1,
        stars: 1,
        nebula: 1,
        atmosphere: 1,
        satellite: 0,
        flare: 0,
        rings: 0.65,
    },
    /** Waiting for the browser: the whole planet, lit like the logo, on the right of the window. */
    orbit: {
        azimuth: -14 * DEG,
        elevation: 9 * DEG,
        distance: 8.4,
        shiftX: 0.78,
        shiftY: -0.04,
        roll: 0,
        tanFov: 0.44,
        exposure: 1,
        stars: 0.5,
        nebula: 1,
        atmosphere: 1,
        satellite: 1,
        flare: 0,
        rings: 1,
    },
    /** Signed in: the camera drifts toward the planet as the orbit closes. */
    arrived: {
        azimuth: 6 * DEG,
        elevation: 6 * DEG,
        distance: 6.6,
        shiftX: 0.55,
        shiftY: -0.04,
        roll: 0,
        tanFov: 0.44,
        exposure: 1.08,
        stars: 0.5,
        nebula: 1,
        atmosphere: 1.1,
        satellite: 1,
        flare: 0,
        rings: 1,
    },
    /** Unlocking messages: the camera drifts a little higher and closer while the person confirms it's them. */
    unlock: {
        azimuth: -6 * DEG,
        elevation: 13 * DEG,
        distance: 7.9,
        shiftX: 0.8,
        shiftY: -0.04,
        roll: 0,
        tanFov: 0.44,
        exposure: 1,
        stars: 0.55,
        nebula: 1,
        atmosphere: 1,
        satellite: 1,
        flare: 0,
        rings: 1,
    },
    /** Making it yours, step by step: each step carries the camera a little further round the day side. */
    profile: setupShot(0),
    look: setupShot(1),
    sound: setupShot(2),
    people: setupShot(3),
    /** Into the app: through the light. */
    through: {
        azimuth: -4 * DEG,
        elevation: 4 * DEG,
        distance: 4.2,
        shiftX: 0.2,
        shiftY: -0.04,
        roll: 0,
        tanFov: 0.44,
        exposure: 1.25,
        stars: 0.3,
        nebula: 1,
        atmosphere: 1.3,
        satellite: 0,
        flare: 0,
        rings: 1,
    },
} satisfies Record<string, ArrivalShot>;

export type ArrivalShotName = keyof typeof ARRIVAL_SHOTS;

/** Easing curves for camera moves. */
export const ease = {
    /** Starts gently and settles slowly: for long camera moves. */
    inOut: (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    /** Settles slowly, like a crane coming to rest. */
    out: (t: number): number => 1 - Math.pow(1 - t, 4),
    /** Gathers speed: for leaving. */
    in: (t: number): number => t * t * t,
    /** A long slow start, then a smooth arrival: the sweep from the sunrise round to the day side. */
    sweep: (t: number): number => {
        const a = t * t * (3 - 2 * t);
        return a * a * (3 - 2 * a);
    },
};

/** Its own timing for one part of a shot during a move, within the move's length. */
export interface ArrivalTrack {
    /** Seconds after the move starts. */
    delay?: number;
    /** Seconds this part takes; by default the rest of the move. */
    seconds?: number;
    curve?: (t: number) => number;
}

/** Separate timings for parts of a shot, so light and camera can each keep their own pace. */
export type ArrivalTracks = Partial<Record<keyof ArrivalShot, ArrivalTrack>>;

interface Move {
    from: ArrivalShot;
    to: ArrivalShot;
    start: number;
    duration: number;
    curve: (t: number) => number;
    tracks: ArrivalTracks;
    done?: () => void;
}

/** The shot a move has reached `elapsed` seconds in. */
function shotDuring(move: Move, elapsed: number): ArrivalShot {
    const base = move.curve(Math.min(1, Math.max(0, elapsed / move.duration)));
    const shot = lerpShot(move.from, move.to, base);
    for (const [key, track] of Object.entries(move.tracks) as [ShotKey, ArrivalTrack][]) {
        const delay = track.delay ?? 0;
        const seconds = track.seconds ?? move.duration - delay;
        const t = Math.min(1, Math.max(0, (elapsed - delay) / Math.max(seconds, 0.001)));
        shot[key] = lerpShot(move.from, move.to, (track.curve ?? move.curve)(t))[key];
    }
    return shot;
}

/** Options for {@link ArrivalScene}. */
export interface ArrivalSceneOptions {
    /** The first shot, shown at once. */
    shot?: ArrivalShotName;
    /**
     * Wall-clock time (ms) the scene's clock counts from. Passing the same origin after a reload keeps the stars,
     * the planet's spin and the satellite exactly where they were.
     */
    clockOrigin?: number;
    /** No camera moves, no pointer drift; changes still fade. */
    reducedMotion?: boolean;
    /** Highest pixel ratio to draw at. The scene steps down from it on slow computers. */
    maxPixelRatio?: number;
    /** Wall clock in ms; replaced in tests to freeze or step time. */
    now?: () => number;
}

/** Where the camera of a shot sits and looks. */
function shotCamera(shot: Pick<ArrivalShot, "azimuth" | "elevation" | "distance">): { pos: Vec3; fwd: Vec3 } {
    const dir: Vec3 = [
        Math.cos(shot.elevation) * Math.sin(shot.azimuth),
        Math.sin(shot.elevation),
        Math.cos(shot.elevation) * Math.cos(shot.azimuth),
    ];
    return { pos: scale(dir, shot.distance), fwd: scale(dir, -1) };
}

/**
 * How far the sun's centre stands clear of the planet's edge, as seen from a shot's camera, in radians. Below zero
 * the planet hides it.
 */
export function sunClearance(shot: Pick<ArrivalShot, "azimuth" | "elevation" | "distance">): number {
    const { fwd } = shotCamera(shot);
    const planetAngle = Math.asin(Math.min(1, 1 / shot.distance));
    return Math.acos(Math.max(-1, Math.min(1, dot(SUN, fwd)))) - planetAngle;
}

/** How big the planet looks: its radius on screen, in half window heights. */
const planetSize = (shot: ArrivalShot): number => Math.tan(Math.asin(Math.min(1, 1 / shot.distance))) / shot.tanFov;

function lerpShot(a: ArrivalShot, b: ArrivalShot, t: number): ArrivalShot {
    const out = { ...a };
    for (const key of SHOT_KEYS) {
        if (key === "azimuth" || key === "roll") {
            // Go the short way round.
            let d = b[key] - a[key];
            d = Math.atan2(Math.sin(d), Math.cos(d));
            out[key] = a[key] + d * t;
        } else {
            out[key] = a[key] + (b[key] - a[key]) * t;
        }
    }
    // The planet grows or shrinks on screen at an even pace, whatever the lens and distance do.
    const size = Math.exp(Math.log(planetSize(a)) + (Math.log(planetSize(b)) - Math.log(planetSize(a))) * t);
    out.tanFov = Math.tan(Math.asin(Math.min(1, 1 / out.distance))) / size;
    return out;
}

const UNIFORMS = [
    "uRes",
    "uTime",
    "uCamPos",
    "uCamR",
    "uCamU",
    "uCamF",
    "uTanFov",
    "uShift",
    "uSun",
    "uSunVis",
    "uSunScreen",
    "uRingN",
    "uRingX",
    "uStars",
    "uExposure",
    "uNebula",
    "uFlare",
    "uAtmos",
    "uSat",
    "uSatTrail",
    "uPulse",
    "uVoid",
    "uRings",
    "uSky",
] as const;
type UniformName = (typeof UNIFORMS)[number];

/** A compiled pass and where its uniforms live. */
interface Pass {
    program: WebGLProgram;
    uniforms: Map<UniformName, WebGLUniformLocation | null>;
}

/** The half-size texture the nebula is drawn into. */
interface SkyTarget {
    framebuffer: WebGLFramebuffer;
    texture: WebGLTexture;
    width: number;
    height: number;
}

/**
 * The live sky behind the arrival: owns a WebGL2 context on the given canvas and draws every frame while it is
 * visible. Create it with {@link ArrivalScene.create}, which returns null when WebGL2 is unavailable.
 */
export class ArrivalScene {
    private readonly gl: WebGL2RenderingContext;
    /** Draws everything; over the sky texture when there is one. */
    private main: Pass | null = null;
    /** Draws the nebula into the sky texture, where the GPU can render to half floats. */
    private skyPass: Pass | null = null;
    private sky: SkyTarget | null = null;
    private buffer: WebGLBuffer | null = null;
    private readonly clockOrigin: number;
    private readonly now: () => number;
    private readonly reducedMotion: boolean;
    private readonly maxPixelRatio: number;
    private pixelRatio: number;
    private current: ArrivalShot;
    private move: Move | null = null;
    private frame: number | undefined;
    private running = false;
    private disposed = false;
    private pointer = { x: 0, y: 0, sx: 0, sy: 0 };
    private pulse = { start: -1, duration: 2.4 };
    private satelliteAngle = { base: 2.1, speed: 0.11 };
    private dock: { start: number; duration: number } | null = null;
    private slowFrames = 0;
    private lastFrame = 0;
    private readonly resizeObserver: ResizeObserver | undefined;

    private constructor(
        private readonly canvas: HTMLCanvasElement,
        gl: WebGL2RenderingContext,
        options: ArrivalSceneOptions,
    ) {
        this.gl = gl;
        this.now = options.now ?? Date.now;
        this.clockOrigin = options.clockOrigin ?? this.now();
        this.reducedMotion = !!options.reducedMotion;
        this.maxPixelRatio = options.maxPixelRatio ?? 1.5;
        this.pixelRatio = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio);
        this.current = { ...ARRIVAL_SHOTS[options.shot ?? "dawn"] };
        this.setup();
        if (typeof ResizeObserver !== "undefined") {
            this.resizeObserver = new ResizeObserver(() => this.resize());
            this.resizeObserver.observe(canvas);
        }
        canvas.addEventListener("webglcontextlost", this.onContextLost);
        canvas.addEventListener("webglcontextrestored", this.onContextRestored);
        document.addEventListener("visibilitychange", this.onVisibility);
        window.addEventListener("pointermove", this.onPointer, { passive: true });
        this.resize();
    }

    /** Creates the scene, or returns null if this computer cannot draw it. */
    public static create(canvas: HTMLCanvasElement, options: ArrivalSceneOptions = {}): ArrivalScene | null {
        const gl = canvas.getContext("webgl2", {
            antialias: false,
            alpha: false,
            depth: false,
            stencil: false,
            powerPreference: "high-performance",
            preserveDrawingBuffer: false,
        });
        if (!gl) return null;
        try {
            return new ArrivalScene(canvas, gl, options);
        } catch {
            return null;
        }
    }

    /** Seconds on the scene's clock. */
    public get time(): number {
        return (this.now() - this.clockOrigin) / 1000;
    }

    /** Starts drawing every frame. */
    public start(): void {
        if (this.running || this.disposed) return;
        this.running = true;
        this.lastFrame = performance.now();
        this.frame = requestAnimationFrame(this.tick);
    }

    /** Stops drawing; the last frame stays on the canvas. */
    public stop(): void {
        this.running = false;
        if (this.frame !== undefined) cancelAnimationFrame(this.frame);
        this.frame = undefined;
    }

    /** Jumps to a shot without moving. */
    public cut(name: ArrivalShotName): void {
        this.move = null;
        this.current = { ...ARRIVAL_SHOTS[name] };
    }

    /**
     * Moves the camera to a shot. Resolves when the move ends. With reduced motion the camera stays put and only
     * the light changes, over a short fade.
     */
    public moveTo(
        name: ArrivalShotName,
        seconds: number,
        curve: (t: number) => number = ease.inOut,
        tracks: ArrivalTracks = {},
    ): Promise<void> {
        const target = ARRIVAL_SHOTS[name];
        const to: ArrivalShot = this.reducedMotion
            ? {
                  ...this.current,
                  exposure: target.exposure,
                  stars: target.stars,
                  nebula: target.nebula,
                  atmosphere: target.atmosphere,
                  satellite: target.satellite,
                  flare: target.flare,
                  rings: target.rings,
              }
            : { ...target };
        const from = this.currentShot();
        return new Promise((resolve) => {
            this.move?.done?.();
            this.move = {
                from,
                to,
                start: this.time,
                duration: Math.max(this.reducedMotion ? Math.min(seconds, 0.6) : seconds, 0.001),
                curve,
                tracks: this.reducedMotion ? {} : tracks,
                done: resolve,
            };
        });
    }

    /** Sends a wave of light once around the outer ring. */
    public pulseRing(seconds = 2.4): void {
        this.pulse = { start: this.time, duration: seconds };
    }

    /** Brings the satellite in to rest on the ring, over the given time. */
    public dockSatellite(seconds = 1.8): void {
        this.dock = { start: this.time, duration: seconds };
    }

    /** Draws one frame at the given scene time, for tests and stills. */
    public renderAt(time: number): void {
        this.draw(time);
    }

    /** Releases the GPU context and every listener. */
    public dispose(): void {
        if (this.disposed) return;
        this.stop();
        this.disposed = true;
        this.resizeObserver?.disconnect();
        this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
        this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
        document.removeEventListener("visibilitychange", this.onVisibility);
        window.removeEventListener("pointermove", this.onPointer);
        const gl = this.gl;
        if (this.main) gl.deleteProgram(this.main.program);
        if (this.skyPass) gl.deleteProgram(this.skyPass.program);
        this.releaseSky();
        if (this.buffer) gl.deleteBuffer(this.buffer);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
    }

    /** Compiles the fragment shader with the given defines into a pass. */
    private linkPass(defines: string[]): Pass {
        const gl = this.gl;
        const compile = (type: number, source: string): WebGLShader => {
            const shader = gl.createShader(type)!;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
                const log = gl.getShaderInfoLog(shader);
                gl.deleteShader(shader);
                throw new Error(`Arrival shader failed: ${log}`);
            }
            return shader;
        };
        const vs = compile(gl.VERTEX_SHADER, ARRIVAL_VERTEX_SHADER);
        const fs = compile(gl.FRAGMENT_SHADER, arrivalFragmentShader(defines));
        const program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.bindAttribLocation(program, 0, "aPos");
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
            throw new Error(`Arrival program failed: ${gl.getProgramInfoLog(program)}`);
        }
        const uniforms = new Map<UniformName, WebGLUniformLocation | null>();
        for (const name of UNIFORMS) uniforms.set(name, gl.getUniformLocation(program, name));
        return { program, uniforms };
    }

    private setup(): void {
        const gl = this.gl;
        // The nebula is soft, so drawing it at half size costs a quarter as much and looks the same. That needs a
        // texture with more precision than 8 bits, or its faint glow would show steps.
        if (gl.getExtension("EXT_color_buffer_float")) {
            this.skyPass = this.linkPass(["PASS_SKY"]);
            this.main = this.linkPass(["SKY_TEXTURE"]);
        } else {
            this.main = this.linkPass([]);
        }
        this.buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        // One triangle that covers the window.
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    }

    /** The sky texture, made or remade to half the canvas's size. Null if the GPU cannot draw into it. */
    private skyTarget(): SkyTarget | null {
        if (!this.skyPass) return null;
        const gl = this.gl;
        const width = Math.max(1, Math.ceil(this.canvas.width / 2));
        const height = Math.max(1, Math.ceil(this.canvas.height / 2));
        if (this.sky?.width === width && this.sky.height === height) return this.sky;
        this.releaseSky();
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (!complete) {
            // Draw the nebula in the main pass from now on.
            gl.deleteFramebuffer(framebuffer);
            gl.deleteTexture(texture);
            gl.deleteProgram(this.skyPass.program);
            gl.deleteProgram(this.main!.program);
            this.skyPass = null;
            this.main = this.linkPass([]);
            return null;
        }
        this.sky = { framebuffer, texture, width, height };
        return this.sky;
    }

    private releaseSky(): void {
        if (!this.sky) return;
        this.gl.deleteFramebuffer(this.sky.framebuffer);
        this.gl.deleteTexture(this.sky.texture);
        this.sky = null;
    }

    private resize(): void {
        const width = Math.max(1, Math.round(this.canvas.clientWidth * this.pixelRatio));
        const height = Math.max(1, Math.round(this.canvas.clientHeight * this.pixelRatio));
        if (this.canvas.width !== width || this.canvas.height !== height) {
            this.canvas.width = width;
            this.canvas.height = height;
            if (!this.running) this.draw(this.time);
        }
    }

    private currentShot(): ArrivalShot {
        if (!this.move) return { ...this.current };
        return shotDuring(this.move, this.time - this.move.start);
    }

    private readonly tick = (now: number): void => {
        if (!this.running) return;
        const dt = now - this.lastFrame;
        this.lastFrame = now;
        // Step the resolution down when frames run long, so the motion stays smooth on slow computers.
        if (dt > 24 && dt < 200) {
            if (++this.slowFrames > 20 && this.pixelRatio > 0.75) {
                this.pixelRatio = Math.max(0.75, this.pixelRatio - 0.25);
                this.slowFrames = 0;
                this.resize();
            }
        } else {
            this.slowFrames = Math.max(0, this.slowFrames - 1);
        }
        this.draw(this.time);
        this.frame = requestAnimationFrame(this.tick);
    };

    private draw(time: number): void {
        const gl = this.gl;
        if (!this.main || gl.isContextLost()) return;

        let shot: ArrivalShot;
        if (this.move) {
            const elapsed = time - this.move.start;
            shot = shotDuring(this.move, elapsed);
            if (elapsed >= this.move.duration) {
                this.current = { ...this.move.to };
                const done = this.move.done;
                this.move = null;
                done?.();
            }
        } else {
            shot = this.current;
        }

        // A slow drift, and a little give toward the pointer, so the frame never sits dead still.
        const p = this.pointer;
        p.sx += (p.x - p.sx) * 0.04;
        p.sy += (p.y - p.sy) * 0.04;
        const drift = this.reducedMotion ? 0 : 1;
        const azimuth = shot.azimuth + drift * (Math.sin(time * 0.071) * 0.006 + p.sx * 0.012);
        const elevation = shot.elevation + drift * (Math.sin(time * 0.053 + 1.3) * 0.003 + p.sy * 0.006);

        const { pos, fwd } = shotCamera({ azimuth, elevation, distance: shot.distance });
        let right = normalize(cross(fwd, [0, 1, 0]));
        let up = cross(right, fwd);
        if (shot.roll) {
            right = rotate(right, fwd, shot.roll);
            up = rotate(up, fwd, shot.roll);
        }

        // How much of the sun shows past the planet's edge, and where it lands on screen.
        const sunVisible = smoothstep(-0.0045, 0.0045, sunClearance({ azimuth, elevation, distance: shot.distance }));
        const sunZ = dot(SUN, fwd);
        const sunScreen: [number, number] =
            sunZ > 0
                ? [dot(SUN, right) / sunZ / shot.tanFov + shot.shiftX, dot(SUN, up) / sunZ / shot.tanFov + shot.shiftY]
                : [100, 100];

        // The satellite circles just outside the rings, or comes in to rest on them.
        const ringZ = cross(RING_N, RING_X);
        let satAngle = this.satelliteAngle.base + time * this.satelliteAngle.speed;
        let satRadius = SATELLITE_ORBIT;
        if (this.dock) {
            const k = ease.inOut(Math.min(1, (time - this.dock.start) / this.dock.duration));
            satRadius = SATELLITE_ORBIT + (2.36 - SATELLITE_ORBIT) * k;
            satAngle += k * 0.4;
        }
        const satPos = add(scale(RING_X, Math.cos(satAngle) * satRadius), scale(ringZ, Math.sin(satAngle) * satRadius));

        // The light starts where the satellite rests, runs one lap, and the ring flashes as it gets back.
        let pulse: [number, number, number] = [0, 0, 0];
        if (this.pulse.start >= 0) {
            const k = (time - this.pulse.start) / this.pulse.duration;
            if (k >= 0) {
                const lap = Math.min(1, k);
                const angle = satAngle + ease.inOut(lap) * Math.PI * 2;
                const head = smoothstep(0, 0.06, lap) * (1 - smoothstep(0.94, 1, lap));
                const after = Math.max(0, k - 0.97) * this.pulse.duration;
                const flash = k > 0.97 ? Math.exp(-after * 2.2) * smoothstep(0, 0.08, after) : 0;
                pulse = [Math.atan2(Math.sin(angle), Math.cos(angle)), flash, head];
            }
        }

        const setUniforms = (pass: Pass, width: number, height: number): void => {
            gl.useProgram(pass.program);
            const u = (name: UniformName): WebGLUniformLocation | null => pass.uniforms.get(name) ?? null;
            gl.uniform2f(u("uRes"), width, height);
            gl.uniform1f(u("uTime"), time);
            gl.uniform3fv(u("uCamPos"), pos);
            gl.uniform3fv(u("uCamR"), right);
            gl.uniform3fv(u("uCamU"), up);
            gl.uniform3fv(u("uCamF"), fwd);
            gl.uniform1f(u("uTanFov"), shot.tanFov);
            gl.uniform2f(u("uShift"), shot.shiftX, shot.shiftY);
            gl.uniform3fv(u("uSun"), SUN);
            gl.uniform1f(u("uSunVis"), sunVisible);
            gl.uniform2fv(u("uSunScreen"), sunScreen);
            gl.uniform3fv(u("uRingN"), RING_N);
            gl.uniform3fv(u("uRingX"), RING_X);
            gl.uniform1f(u("uStars"), shot.stars);
            gl.uniform1f(u("uExposure"), shot.exposure);
            gl.uniform1f(u("uNebula"), shot.nebula);
            gl.uniform1f(u("uFlare"), shot.flare);
            gl.uniform1f(u("uAtmos"), shot.atmosphere);
            gl.uniform4f(u("uSat"), satPos[0], satPos[1], satPos[2], shot.satellite);
            gl.uniform1f(u("uSatTrail"), shot.satellite * (this.dock ? 0.4 : 1));
            gl.uniform3fv(u("uPulse"), pulse);
            gl.uniform3fv(u("uVoid"), VOID);
            gl.uniform1f(u("uRings"), shot.rings);
            gl.uniform1i(u("uSky"), 0);
        };

        const sky = this.skyTarget();
        if (sky && this.skyPass) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, sky.framebuffer);
            gl.viewport(0, 0, sky.width, sky.height);
            setUniforms(this.skyPass, sky.width, sky.height);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, sky.texture);
        }
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        setUniforms(this.main, this.canvas.width, this.canvas.height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    private readonly onPointer = (event: PointerEvent): void => {
        this.pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
        this.pointer.y = (event.clientY / window.innerHeight) * 2 - 1;
    };

    private readonly onVisibility = (): void => {
        if (document.hidden) {
            this.stop();
        } else if (!this.disposed) {
            this.start();
        }
    };

    private readonly onContextLost = (event: Event): void => {
        event.preventDefault();
        this.stop();
    };

    private readonly onContextRestored = (): void => {
        this.sky = null;
        this.setup();
        this.start();
    };
}

function smoothstep(a: number, b: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}
