/**
 * Shared GLSL + JS reference utilities for analytically anti-aliased regular grids
 * and checkerboards (exact 1D box-filtered periodic antiderivatives, float32-safe
 * at large world-scroll coordinates, energy-conserving, zero Moiré past Nyquist).
 */

export const ANALYTICAL_GRID_FRAG_PARS = `
#ifndef ANALYTICAL_GRID_GLSL
#define ANALYTICAL_GRID_GLSL
vec2 evalGridDeriv(vec2 uv) {
  vec4 uvDDXY = vec4(dFdx(uv), dFdy(uv));
  return vec2(length(uvDDXY.xz), length(uvDDXY.yw));
}

float evalPristineGrid(vec2 uv, vec2 uvDeriv, float lineWidth) {
  float w = clamp(lineWidth, 1e-4, 0.5);
  vec2 deriv = max(uvDeriv, vec2(1e-5));
  vec2 d = clamp(deriv, vec2(1e-5), vec2(1.0));
  vec2 uLocal = fract(uv + 0.5 * w);
  vec2 a = uLocal - 0.5 * d;
  vec2 b = uLocal + 0.5 * d;
  vec2 pA = floor(a) * w + min(fract(a), vec2(w));
  vec2 pB = floor(b) * w + min(fract(b), vec2(w));
  vec2 g = clamp((pB - pA) / d, vec2(0.0), vec2(1.0));
  g = mix(g, vec2(w), smoothstep(0.75, 1.0, deriv));
  return clamp(g.x + g.y - g.x * g.y, 0.0, 1.0);
}

float evalAnalyticalChecker(vec2 uv, vec2 uvDeriv) {
  vec2 deriv = max(uvDeriv, vec2(1e-5));
  vec2 d = clamp(deriv, vec2(1e-5), vec2(2.0));
  vec2 uLocal = fract(uv * 0.5) * 2.0;
  vec2 a = uLocal - 0.5 * d;
  vec2 b = uLocal + 0.5 * d;
  vec2 triA = 1.0 - abs(fract(a * 0.5) * 2.0 - 1.0);
  vec2 triB = 1.0 - abs(fract(b * 0.5) * 2.0 - 1.0);
  vec2 i = clamp((triB - triA) / d, vec2(-1.0), vec2(1.0));
  i = mix(i, vec2(0.0), smoothstep(1.4, 2.0, deriv));
  return 0.5 - 0.5 * i.x * i.y;
}
#endif
`;

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function clampRange(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function fract(x) {
  return x - Math.floor(x);
}

function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Exact 1D box-filtered periodic pulse integral (JS mirror of GLSL `evalPristineGrid`).
 * Lines of width `lineWidth` sit centered on integer coordinates; converges to exact DC
 * average `lineWidth` for `deriv >= 1.0` with zero Moiré.
 */
export function evalPristineGrid1D(u, uvDeriv, lineWidth) {
  const w = clampRange(lineWidth, 1e-4, 0.5);
  const deriv = Math.max(Math.abs(uvDeriv), 1e-5);
  const d = clampRange(deriv, 1e-5, 1.0);
  const uLocal = fract(u + 0.5 * w);
  const a = uLocal - 0.5 * d;
  const b = uLocal + 0.5 * d;
  const pA = Math.floor(a) * w + Math.min(fract(a), w);
  const pB = Math.floor(b) * w + Math.min(fract(b), w);
  const g = clamp01((pB - pA) / d);
  const fade = smoothstep(0.75, 1.0, deriv);
  return g + (w - g) * fade;
}

/** Exact 2D analytical grid coverage (probabilistic union `gx + gy - gx * gy`). */
export function evalPristineGrid2D(u, v, du, dv, lineWidth) {
  const gx = evalPristineGrid1D(u, du, lineWidth);
  const gy = evalPristineGrid1D(v, dv, lineWidth);
  return clamp01(gx + gy - gx * gy);
}

function evalCheckerAxis1D(u, uvDeriv) {
  const deriv = Math.max(Math.abs(uvDeriv), 1e-5);
  const d = clampRange(deriv, 1e-5, 2.0);
  const uLocal = fract(u * 0.5) * 2.0;
  const a = uLocal - 0.5 * d;
  const b = uLocal + 0.5 * d;
  const triA = 1.0 - Math.abs(fract(a * 0.5) * 2.0 - 1.0);
  const triB = 1.0 - Math.abs(fract(b * 0.5) * 2.0 - 1.0);
  const val = clampRange((triB - triA) / d, -1.0, 1.0);
  return val * (1.0 - smoothstep(1.4, 2.0, deriv));
}

/** Exact 2D box-filtered analytical checkerboard (JS mirror of GLSL `evalAnalyticalChecker`). */
export function evalAnalyticalChecker2D(u, v, du, dv) {
  return 0.5 - 0.5 * evalCheckerAxis1D(u, du) * evalCheckerAxis1D(v, dv);
}
