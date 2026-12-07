/*
Copyright 2026 Gabriel

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

/**
 * The arrival sky, drawn in one full-window pass: the Aether planet with the two rings of its logo, the sun, an
 * atmosphere, stars, a faint nebula and a satellite. Everything is traced per pixel, so there are no meshes,
 * textures or downloads. Light is added up in linear colour, then tone-mapped, dithered and laid over the void colour
 * the window is filled with before the page paints.
 *
 * Units: the planet has radius 1 and sits at the origin.
 */

export const ARRIVAL_VERTEX_SHADER = /* glsl */ `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const ARRIVAL_FRAGMENT_SHADER = /* glsl */ `#version 300 es
precision highp float;
out vec4 fragColor;

uniform vec2 uRes;
uniform float uTime;
uniform vec3 uCamPos, uCamR, uCamU, uCamF;
uniform float uTanFov;
uniform vec2 uShift;
uniform vec3 uSun;
uniform float uSunVis;
uniform vec2 uSunScreen;
uniform vec3 uRingN, uRingX;
uniform float uStars, uExposure, uNebula, uFlare, uAtmos, uRings;
uniform vec4 uSat;
uniform float uSatTrail;
uniform vec3 uPulse;
uniform vec3 uVoid;
uniform sampler2D uSky;

const float PI = 3.14159265;
const float RING_IN = 1.28;
const float RING_OUT = 2.6;

// Linear-light brand colours (from the sRGB palette of the landing page).
const vec3 GELO = vec3(0.831, 0.820, 0.922);
const vec3 BAND1 = vec3(0.474, 0.509, 0.745);
const vec3 BAND2 = vec3(0.291, 0.346, 0.624);
const vec3 POLE = vec3(0.347, 0.468, 0.791);
const vec3 WARM = vec3(0.888, 0.672, 0.552);
const vec3 POLAR = vec3(0.270, 0.686, 0.823);
const vec3 NETUNO = vec3(0.270, 0.423, 0.871);
const vec3 DUST = vec3(0.105, 0.152, 0.332);

float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}
vec4 hash43(vec3 p) {
    vec4 q = fract(vec4(p.xyzx) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
    q += dot(q, q.wzxy + 33.33);
    return fract((q.xxyz + q.yzzw) * q.zywx);
}
float vnoise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash13(i), b = hash13(i + vec3(1, 0, 0)), c = hash13(i + vec3(0, 1, 0)), d = hash13(i + vec3(1, 1, 0));
    float e = hash13(i + vec3(0, 0, 1)), g = hash13(i + vec3(1, 0, 1)), h = hash13(i + vec3(0, 1, 1)), k = hash13(i + 1.0);
    return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z) * 2.0 - 1.0;
}
float fbm(vec3 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) {
        s += a * vnoise(p);
        p = p * 2.03 + vec3(1.7, 9.2, 3.1);
        a *= 0.5;
    }
    return s;
}

// A band that fades to its average once it is finer than a pixel, so far rings do not shimmer.
float wav(float r, float f, float o, float fw) {
    float k = clamp(1.0 - fw * f * 0.35, 0.0, 1.0);
    return mix(0.5, 0.5 + 0.5 * sin(r * f + o), k);
}
float gaussAA(float x, float c, float s, float fw) {
    float s2 = sqrt(s * s + fw * fw);
    float d = (x - c) / s2;
    return exp(-d * d) * (s / s2);
}

/** Ring density, colour mix (0 Neptune blue .. 1 polar cyan) and brightness at radius r. */
vec3 ringProfile(float r, float fw) {
    if (r < RING_IN || r > RING_OUT) return vec3(0.0);
    float d = 0.0;
    float mixc = 0.0;
    if (r > 1.32 && r < 1.66) d = 0.06 + 0.06 * wav(r, 180.0, 1.0, fw) * wav(r, 47.0, 2.0, fw);
    float b = smoothstep(1.655, 1.675, r) * (1.0 - smoothstep(1.79, 1.805, r));
    d = max(d, b * (0.72 + 0.18 * wav(r, 420.0, 0.3, fw) + 0.1 * wav(r, 1300.0, 4.0, fw)));
    if (r > 1.805 && r < 2.24) {
        float k = (r - 1.805) / 0.435;
        float ringlets = 0.05 * pow(wav(r, 260.0, 0.7, fw), 6.0);
        d = max(d, 0.025 + ringlets + 0.12 * gaussAA(k, 0.62, 0.012, fw * 2.3) + 0.07 * gaussAA(k, 0.3, 0.008, fw * 2.3));
        mixc = k;
    }
    float a = smoothstep(2.235, 2.26, r) * (1.0 - smoothstep(2.465, 2.485, r));
    if (a > 0.0) {
        float v = 0.78 + 0.14 * wav(r, 520.0, 1.1, fw) + 0.08 * wav(r, 1700.0, 2.2, fw);
        v *= 1.0 - 0.92 * gaussAA(r, 2.41, 0.0045, fw);
        v *= 1.0 - 0.35 * gaussAA(r, 2.33, 0.003, fw);
        d = max(d, a * v);
        mixc = 1.0;
    }
    d = max(d, 0.42 * gaussAA(r, 2.555, 0.004, fw));
    if (r > 2.5) mixc = 1.0;
    float alb = 0.62 + 0.18 * wav(r, 95.0, 0.4, fw) + 0.12 * wav(r, 330.0, 1.7, fw)
        + 0.08 * pow(wav(r, 2100.0, 0.9, fw), 3.0);
    return vec3(min(d, 1.0), mixc, alb);
}

float raySphere(vec3 ro, vec3 rd, float r) {
    float b = dot(ro, rd);
    float c = dot(ro, ro) - r * r;
    float h = b * b - c;
    if (h < 0.0) return -1.0;
    return -b - sqrt(h);
}

vec3 nebula(vec3 rd) {
    vec3 p = rd * 2.1 + vec3(0.0, 0.0, uTime * 0.0035);
    float big = fbm(p);
    float mid = fbm(p * 2.6 + big * 1.3 + 4.0);
    float dens = smoothstep(-0.1, 0.75, big + mid * 0.45);
    vec3 teal = vec3(0.035, 0.20, 0.27);
    vec3 blue = vec3(0.045, 0.075, 0.30);
    vec3 violet = vec3(0.13, 0.055, 0.25);
    vec3 col = mix(blue, teal, smoothstep(-0.3, 0.4, mid));
    col = mix(col, violet, smoothstep(0.1, 0.6, big) * 0.7);
    // Dust lanes that eat into the glow.
    float lanes = smoothstep(0.05, 0.45, fbm(p * 3.4 + 9.0));
    return col * dens * dens * (1.0 - lanes * 0.55) * 0.05;
}

vec3 starLayer(vec3 rd, float scale, float density, float pix, float seed) {
    vec3 a = abs(rd);
    vec2 uv;
    float face;
    if (a.x >= a.y && a.x >= a.z) { uv = rd.yz / a.x; face = sign(rd.x); }
    else if (a.y >= a.z) { uv = rd.xz / a.y; face = 2.0 * sign(rd.y); }
    else { uv = rd.xy / a.z; face = 3.0 * sign(rd.z); }
    vec2 cell = floor(uv * scale);
    vec4 h = hash43(vec3(cell, face * 17.0 + seed));
    if (h.x > density) return vec3(0.0);
    vec2 c = (cell + 0.3 + 0.4 * h.yz) / scale;
    vec3 dir;
    if (abs(face) < 1.5) dir = vec3(face, c.x, c.y);
    else if (abs(face) < 2.5) dir = vec3(c.x, face * 0.5, c.y);
    else dir = vec3(c.x, c.y, face / 3.0);
    dir = normalize(dir);
    float d = length(rd - dir);
    float bright = pow(h.w, 12.0) * 2.6 + 0.006 + 0.02 * h.w * h.w * h.w;
    float sigma = pix * 0.62;
    float core = exp(-d * d / (2.0 * sigma * sigma));
    float halo = exp(-d / (pix * 2.2)) * 0.05 * smoothstep(0.6, 1.0, h.w);
    float tw = 0.72 + 0.28 * sin(uTime * (0.9 + h.y * 2.4) + h.z * 60.0) * sin(uTime * 0.53 + h.x * 31.0);
    vec3 tint = mix(vec3(0.70, 0.82, 1.0), vec3(1.0, 0.86, 0.72), smoothstep(0.55, 1.0, fract(h.y * 7.3)));
    return tint * bright * (core + halo) * tw;
}

vec3 stars(vec3 rd, float pix) {
    vec3 s = starLayer(rd, 55.0, 0.16, pix, 1.0);
    s += starLayer(rd, 120.0, 0.07, pix, 2.0) * 0.6;
    s += starLayer(rd, 260.0, 0.035, pix, 3.0) * 0.4;
    return s;
}

/** Banded ice surface of the planet at unit normal n, in the planet's own frame. */
vec3 surface(vec3 n) {
    vec3 ringZ = cross(uRingX, uRingN);
    float lat = dot(n, uRingN);
    float x = dot(n, uRingX), z = dot(n, ringZ);
    float spin = uTime * (0.010 + 0.008 * (1.0 - abs(lat)));
    float cs = cos(spin), sn = sin(spin);
    vec3 q = vec3(x * cs - z * sn, lat, x * sn + z * cs);
    float warp = fbm(vec3(q.x * 2.2, q.y * 9.0, q.z * 2.2) + 3.0);
    float turb = vnoise(vec3(q.x * 6.0, q.y * 30.0, q.z * 6.0) + warp * 2.0);
    float bands = sin(lat * 22.0 + warp * 2.0 + turb * 0.14);
    float bands2 = sin(lat * 57.0 + warp * 3.0 + turb * 0.22);
    float bands3 = sin(lat * 140.0 + warp * 6.0 + turb * 1.2);
    vec3 col = mix(GELO, BAND1, smoothstep(-0.4, 1.0, bands) * 0.42);
    col = mix(col, BAND2, smoothstep(0.45, 1.0, bands2) * 0.24);
    col *= 0.985 + 0.015 * bands3;
    col = mix(col, WARM, smoothstep(0.3, 0.0, abs(lat)) * 0.12 * (0.5 + 0.5 * turb));
    col = mix(col, POLE, smoothstep(0.55, 0.95, abs(lat)) * 0.5);
    return col * 0.86;
}

vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
vec3 toSrgb(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
    vec2 frag = gl_FragCoord.xy;
    vec2 uv = (frag - 0.5 * uRes) / uRes.y * 2.0;
    vec2 lens = (uv - uShift) * uTanFov;
    vec3 rd = normalize(uCamF + uCamR * lens.x + uCamU * lens.y);
    vec3 ro = uCamPos;
    float pix = 2.0 * uTanFov / uRes.y;
    vec3 L = normalize(uSun);

    // --- Sky behind everything.
#ifdef PASS_SKY
    fragColor = vec4(nebula(rd) * uNebula, 1.0);
    return;
#endif
#ifdef SKY_TEXTURE
    vec3 col = texture(uSky, frag / uRes).rgb;
#else
    vec3 col = nebula(rd) * uNebula;
#endif
    col += stars(rd, pix) * uStars;
    // Distance from the sun on screen, in half window heights: glare is a lens effect, so it keeps its size on
    // screen whatever the lens.
    float sunCos = max(dot(rd, L), 0.0);
    float sunS = acos(clamp(dot(rd, L), -1.0, 1.0)) / uTanFov;
    // A soft haze around the sun that the planet's edge cuts into.
    col += POLAR * exp(-sunS * 1.6) * 0.016 * uAtmos;

    // --- Planet. Shaded at the hit point, or for rays that just miss, at the nearest point of its edge, so the
    // edge can be blended by how much of the pixel it covers.
    float tP = raySphere(ro, rd, 1.0);
    float tc = max(-dot(ro, rd), 0.0);
    vec3 pc = ro + rd * tc;
    float h = length(pc) - 1.0;
    float edgePx = pix * tc;
    float cover = tP > 0.0 ? 1.0 : 0.0;
    if (tc > 0.0) cover = clamp(0.5 - h / max(edgePx, 1e-5), 0.0, 1.0);
    if (cover > 0.0) {
        vec3 p = tP > 0.0 ? ro + rd * tP : normalize(pc);
        vec3 n = normalize(p);
        vec3 base = surface(n);
        float ndl = dot(n, L);
        float mu = max(dot(n, -rd), 0.0);
        // Lambert with a little wrap, as a hazy atmosphere carries light just past the terminator, and a touch of
        // limb darkening.
        float day = clamp((ndl + 0.07) / 1.07, 0.0, 1.0);
        day = day * sqrt(day) * (0.82 + 0.18 * mu);
        // The rings shade the planet in bands.
        float sh = 1.0;
        float den = dot(L, uRingN);
        if (abs(den) > 1e-4) {
            float t = -dot(p, uRingN) / den;
            if (t > 0.0) sh = 1.0 - ringProfile(length(p + L * t), 0.07).x * 0.55;
        }
        vec3 lit = base * day * mix(1.0, sh, smoothstep(-0.1, 0.2, ndl));
        float term = smoothstep(0.12, 0.0, abs(ndl - 0.03)) * smoothstep(-0.05, 0.05, ndl);
        lit += WARM * term * 0.035 * sh;
        // Light the rings throw back onto the night side.
        lit += POLAR * 0.006 * (1.0 - day);
        // Edge of the atmosphere on the disc itself, brightest where it faces the sun.
        float fres = pow(1.0 - mu, 4.0);
        float limbLight = smoothstep(-0.15, 0.55, ndl);
        lit += POLAR * fres * 0.75 * limbLight * uAtmos;
        col = mix(col, lit, cover);
    }

    // --- Atmosphere around the edge of the disc, with forward scattering toward the sun. It thins out quickly
    // over the disc and slowly into space.
    if (tc > 0.0 && h > -0.08) {
        float thin = exp(-(h >= 0.0 ? h / 0.022 : -h / 0.007));
        float wide = exp(-max(h, 0.0) / 0.12) * smoothstep(-0.03, 0.0, h);
        // A faint second layer floating just above the air, as in photographs from orbit.
        float airglow = exp(-abs(h - 0.014) / 0.0035);
        float side = smoothstep(-0.2, 0.5, dot(normalize(pc), L));
        float fwd = exp(-sunS * 1.9) * 1.3 + exp(-sunS * 7.0) * 2.6;
        // Deep blue far from the sun, cyan nearer, white where it burns through.
        vec3 tint = mix(NETUNO * 0.8, POLAR, smoothstep(0.05, 1.1, fwd + side * 0.6));
        tint = mix(tint, vec3(0.95, 0.97, 1.0), smoothstep(1.6, 3.8, fwd));
        vec3 a = tint * (thin * (0.1 * side + 0.75 * fwd) + wide * 0.035 * (side * 0.5 + fwd * 0.6));
        a += POLAR * airglow * 0.07 * (side * 0.5 + fwd);
        a += vec3(0.9, 0.95, 1.0) * thin * exp(-sunS * sunS * 160.0) * 5.0;
        col += a * uAtmos;
    }

    // --- Rings: traced against the ring plane, drawn over the planet only where they are nearer.
    float den = dot(rd, uRingN);
    float tR = abs(den) > 1e-5 ? -dot(ro, uRingN) / den : -1.0;
    if (tR > 0.0 && (tP < 0.0 || tR < tP)) {
        vec3 q = ro + rd * tR;
        float r = length(q);
        float fw = max(fwidth(r), 1e-5);
        vec3 prof = ringProfile(r, fw);
        float d = prof.x;
        if (d > 0.002) {
            vec3 rc = mix(mix(NETUNO, POLAR, prof.y), GELO, 0.3) * (0.42 + 0.62 * prof.z);
            rc = mix(DUST, rc, smoothstep(0.08, 0.5, d));
            float ndl = dot(uRingN, L), ndv = dot(uRingN, -rd);
            float sameSide = step(0.0, ndl * ndv);
            float lit = mix((1.0 - d) * 1.3 + 0.06, 0.5 + 0.45 * abs(ndl), sameSide);
            float fwd = exp(-sunS * 1.4) * 0.8 + exp(-sunS * 6.0) * 1.1;
            // Shadow of the planet across the rings, with a soft edge.
            vec3 oc = q;
            float bq = dot(oc, L);
            float closest = length(oc - L * bq);
            float shadow = bq < 0.0 ? mix(0.12, 1.0, smoothstep(0.9, 1.1, closest)) : 1.0;
            // Ice catching the light.
            float ang = atan(dot(q, cross(uRingN, uRingX)), dot(q, uRingX));
            vec2 cid = vec2(r * 900.0, ang * 260.0);
            float px = 1.0 / max(fwidth(cid.x), 1e-4);
            float glint = step(0.9965, hash13(vec3(floor(cid), 5.0)))
                * (0.5 + 0.5 * sin(uTime * 3.0 + hash13(vec3(floor(cid), 9.0)) * 40.0)) * smoothstep(1.5, 4.0, px);
            vec3 ringCol = (rc * (lit + fwd) + vec3(glint) * 0.8 * d) * shadow;
            // When the person arrives, a light runs once round the outer ring with a tail behind it, then the whole
            // ring flashes as the orbit closes.
            float outer = smoothstep(2.2, 2.27, r) * (1.0 - smoothstep(2.47, 2.58, r));
            if (uPulse.z > 0.0) {
                float da = mod(ang - uPulse.x + PI, 2.0 * PI) - PI;
                float head = exp(-da * da * 90.0) * 2.6 + exp(da * 1.3) * step(da, 0.0) * 0.9;
                ringCol += mix(POLAR, vec3(1.0), 0.35) * head * uPulse.z * outer * 2.2;
            }
            ringCol += POLAR * uPulse.y * outer * 1.6;
            float alpha = clamp(d * 0.8, 0.0, 1.0) * uRings;
            col = col * (1.0 - alpha) + ringCol * alpha * 0.85;
        }
        // The satellite's wake in the ring plane, just outside the rings.
        if (uSatTrail > 0.0) {
            float rs = length(uSat.xyz);
            float w = clamp(fw * 1.2, 0.004, 0.03);
            // Fades where the ring plane is seen edge-on, so the wake never smears into a line across the sky.
            float band = exp(-pow((r - rs) / w, 2.0)) * smoothstep(0.08, 0.02, fw);
            float ang = atan(dot(q, cross(uRingN, uRingX)), dot(q, uRingX));
            float sa = atan(dot(uSat.xyz, cross(uRingN, uRingX)), dot(uSat.xyz, uRingX));
            float da = mod(sa - ang, 2.0 * PI);
            float tail = exp(-da * 1.6) * step(0.0, da);
            col += POLAR * band * tail * 0.35 * uSatTrail;
        }
    }

    // --- Satellite: a point of light, hidden when the planet is in front of it.
    if (uSat.w > 0.0) {
        vec3 toS = uSat.xyz - ro;
        float ts = dot(toS, rd);
        if (ts > 0.0 && (tP < 0.0 || ts < tP)) {
            float dd = length(toS - rd * ts) / ts;
            float core = exp(-dd * dd / (pix * pix * 0.9));
            float halo = exp(-dd / (pix * 5.0)) * 0.12;
            float blink = 0.55 + 0.45 * smoothstep(0.82, 1.0, sin(uTime * 3.1));
            col += mix(vec3(0.75, 0.95, 1.0), POLAR, 0.3) * (core * 3.0 + halo) * uSat.w * blink;
        }
    }

    // --- The sun itself: occluded by the planet, so it rises over the edge like a diamond ring.
    if (tP < 0.0) {
        col += vec3(1.0, 0.97, 0.92) * smoothstep(0.011, 0.006, sunS) * 30.0;
    }
    // Lens glare from the sun (a lens effect, so it sits over the planet too).
    float g = uSunVis * (1.0 + uFlare);
    // The bright core only shows where the sun is not behind the planet; the wider glare is in the lens.
    col += vec3(0.92, 0.96, 1.0) * g
        * (exp(-sunS * sunS * 2500.0) * 2.0 * (1.0 - cover) + exp(-sunS * 16.0) * 0.16 + exp(-sunS * 3.2) * 0.022);
    vec2 sp = (uv - uSunScreen);
    float streak = exp(-abs(sp.y) * 420.0) * exp(-abs(sp.x) * 3.2) * 0.14;
    col += mix(POLAR, vec3(1.0), 0.35) * streak * g;
    // Flash that carries the person into the app.
    col += vec3(0.85, 0.92, 1.0) * uFlare * uFlare * 0.25 * (0.6 + 0.4 * exp(-sunS));

    // --- Finish: exposure, film curve, vignette, then over the void colour, dithered against banding.
    col *= uExposure;
    vec2 vq = frag / uRes - 0.5;
    col *= 1.0 - dot(vq, vq) * 0.55;
    vec3 mapped = toSrgb(aces(col));
    vec3 outc = uVoid + mapped * (1.0 - uVoid);
    float dither = (hash13(vec3(frag, fract(uTime) * 61.0)) + hash13(vec3(frag + 17.0, fract(uTime) * 37.0)) - 1.0) / 255.0;
    fragColor = vec4(outc + dither, 1.0);
}
`;

/**
 * The fragment shader, compiled for one of two passes by a line of defines placed after `#version`:
 * - `PASS_SKY`: just the nebula. It is soft, so it is drawn at half size into a texture.
 * - `SKY_TEXTURE`: everything else, over that texture. Without it, the nebula is drawn in the same pass.
 */
export function arrivalFragmentShader(defines: string[]): string {
    return ARRIVAL_FRAGMENT_SHADER.replace(
        "#version 300 es\n",
        `#version 300 es\n${defines.map((d) => `#define ${d}\n`).join("")}`,
    );
}
